// Crash-recovery backup per window (issue #50, D-073): every window writes its own key and holds its own
// Web Lock; a new window takes over at most one abandoned backup (atomically), the old single key
// `aidraft.autosave.v1` is one of them (taken over: copied into the window's key and removed when unchanged,
// never discarded nor taken at startup while changed lately – #103), only superseded backups of a file are
// removed automatically, a project without a file never. Several "windows" = WindowBackups over ONE
// fake localStorage and in-memory Web Locks (tests/fakes). The storage is compared byte for byte.
import './offline-setup';
import { FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { BackupData, BackupInfo, type BigStore, describe, discardBlock, LEGACY_ID, LEGACY_KEY, LEGACY_RECENT_MS, parseBackup, recentLegacy, sameBackups, slotKey, supersededGuest, TOLD_KEY, WindowBackups, WINDOW_HINT } from '../src/local/backup';
import type { LockApi } from '../src/local/projectlock';
import { lockName } from '../src/local/projectlock';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Loc = BackupData['loc'];
const memory: Loc = { kind: 'memory' };
const local = (file: string): Loc => ({ kind: 'local', dir: '/doc/AIDraft/x', file });
const drive = (fileId: string): Loc => ({ kind: 'drive', fileId, folderId: null } as Loc);
let clock = 1000;
const bk = (title: string, loc: Loc = memory, o: Partial<BackupData> = {}): BackupData => ({
  project: { meta: { title }, blocks: [{ id: 'b1', type: 'action', text: title }] },
  loc,
  name: title,
  dirty: loc?.kind === 'memory',
  guestPid: null,
  backupId: `id${title.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
  at: ++clock,
  ...o,
});

/** One device: a shared localStorage and lock hub; windows with their own sessionStorage. */
function device(entries: Record<string, string> = {}) {
  const ls = new FakeStorage(entries);
  const locks = new FakeLockHub();
  /** The windows' clock (null = the real one). */
  const time = { now: null as number | null };
  let n = 0;
  const win = (name: string, session = new FakeStorage(), opts: { noLocks?: boolean; wrap?: (l: LockApi) => LockApi; account?: () => string | null; inFile?: (uid: string, fileId: string, at: number, read: () => Promise<unknown>) => Promise<boolean>; changed?: () => void; began?: () => void; big?: BigStore; keepAside?: (d: BackupData & { owner: string | null }) => Promise<boolean> } = {}) => {
    const client = locks.client(name);
    const b = new WindowBackups({
      storage: ls,
      session,
      locks: opts.noLocks ? null : opts.wrap ? opts.wrap(client) : client,
      newId: () => `${name.replace(/[^a-z0-9]/g, '')}${++n}`,
      reloadWaitMs: 60,
      now: () => time.now ?? Date.now(),
      ...(opts.account ? { account: opts.account } : {}),
      ...(opts.keepAside ? { keepAside: opts.keepAside } : {}),
      ...(opts.inFile ? { inFile: opts.inFile } : {}),
      ...(opts.began ? { began: opts.began } : {}),
      goneMs: 10,
      ...(opts.changed ? { changed: opts.changed } : {}), ...(opts.big ? { big: opts.big } : {}),
    });
    return { b, session, name };
  };
  return { ls, locks, win, time };
}

const parseOf = (ls: FakeStorage, id: string) => JSON.parse(ls.getItem(slotKey(id)) ?? 'null') as BackupData | null;
const titleOf = (d: BackupData | null | undefined) => (d?.project as { meta?: { title?: string } } | undefined)?.meta?.title ?? null;

// ------------------------------------------------------------------ B1 – every window its own key
{
  const { ls, win } = device();
  const A = win('a');
  const B = win('b');
  eq('B1 start bez záloh: nic k obnovení (A)', await A.b.start(), null);
  eq('B1 start bez záloh: nic k obnovení (B)', await B.b.start(), null);
  eq('B1 zápis A', await A.b.write(bk('A')), 'ok');
  eq('B1 zápis B', await B.b.write(bk('B')), 'ok');
  eq('B1 dva klíče, starý klíč nevznikl', Object.keys(ls.snapshot()), [slotKey(A.b.id!), slotKey(B.b.id!)].sort());
  eq('B1 záloha A zůstala A', titleOf(JSON.parse(ls.getItem(slotKey(A.b.id!))!)), 'A');
  eq('B1 id okna v sessionStorage', A.session.getItem(WINDOW_HINT), A.b.id);
}

// ------------------------------------------------------------------ B2 – crashed window's backup restored by a new one
{
  const { ls, locks, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  const dataA = bk('A', memory, { guestPid: 'pidX' });
  await A.b.write(dataA);
  await B.b.write(bk('B'));
  const bBefore = ls.getItem(slotKey(B.b.id!));
  const aId = A.b.id!;
  locks.crash('a');
  const C = win('c');
  const t = await C.b.start();
  eq('B2 C dostane zálohu A (bajtově)', JSON.stringify(t?.data), JSON.stringify(dataA));
  eq('B2 není vlastní (hlášení se ukáže)', t?.own, false);
  eq('B2 C drží zámek zálohy A', locks.holder(lockName.backup(aId)), 'c');
  t!.adopt();
  eq('B2 C pokračuje v klíči A (nic se nekopíruje)', C.b.id, aId);
  eq('B2 nápověda C = id A', C.session.getItem(WINDOW_HINT), aId);
  await wait(0);
  eq('B2 vlastní nová záloha C uvolněna', locks.holder(lockName.backup('c3')), undefined);
  eq('B2 záloha B beze změny', ls.getItem(slotKey(B.b.id!)), bBefore);
  await C.b.write(bk('A2'));
  eq('B2 C zapisuje do klíče A', titleOf(JSON.parse(ls.getItem(slotKey(aId))!)), 'A2');
  eq('B2 žádný další klíč', Object.keys(ls.snapshot()).length, 2);
}

// ------------------------------------------------------------------ B3 – all windows running: nothing restored
{
  const { ls, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  await A.b.write(bk('A'));
  await B.b.write(bk('B'));
  const before = ls.snapshot();
  const C = win('c');
  eq('B3 C nic neobnoví (Hub)', await C.b.start(), null);
  eq('B3 úložiště beze změny', ls.snapshot(), before);
  eq('B3 seznam opuštěných prázdný', await C.b.list(), []);
}

// ------------------------------------------------------------------ B4 – two tabs start together, one abandoned backup
{
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('A'));
  const before = ls.snapshot();
  locks.crash('a');
  const C = win('c');
  const D = win('d');
  const [tc, td] = await Promise.all([C.b.start(), D.b.start()]);
  eq('B4 zálohu A dostane právě jedno okno', [titleOf(tc?.data), titleOf(td?.data)].filter((x) => x === 'A').length, 1);
  eq('B4 nic nezmizelo', ls.snapshot(), before);
}

// ------------------------------------------------------------------ B4b – two abandoned, two tabs: each another one
{
  const { locks, win } = device();
  const A = win('a');
  const X = win('x');
  await A.b.start();
  await X.b.start();
  await X.b.write(bk('X', memory, { dirty: false }));
  await A.b.write(bk('A', memory, { dirty: false }));
  locks.crash('a');
  locks.crash('x');
  const C = win('c');
  const D = win('d');
  const [tc, td] = await Promise.all([C.b.start(), D.b.start()]);
  eq('B4b každé okno jinou zálohu, novější první', [titleOf(tc?.data), titleOf(td?.data)].sort(), ['A', 'X']);
  eq('B4b první okno dostane novější', titleOf(tc?.data), 'A');
}

// ------------------------------------------------------------------ B5 – reload: the tab's own backup first
{
  const { locks, win } = device();
  const A = win('a');
  await A.b.start();
  const aId = A.b.id!;
  await A.b.write(bk('Vlastní'));
  // A newer abandoned backup exists.
  const O = win('o');
  await O.b.start();
  await O.b.write(bk('Novější'));
  locks.crash('o');
  // Reload: the old page still holds its lock for a moment.
  setTimeout(() => locks.crash('a'), 20);
  const A2 = win('a2', A.session);
  const t = await A2.b.start();
  eq('B5 reload obnoví vlastní zálohu', titleOf(t?.data), 'Vlastní');
  eq('B5 vlastní = bez hlášení', t?.own, true);
  eq('B5 stejné id', A2.b.id, aId);
  eq('B5 novější opuštěná zůstává v seznamu', (await A2.b.list()).map((b) => b.title), ['Novější']);
}

// ------------------------------------------------------------------ B6 – duplicated tab: a new id, the original untouched
{
  const { ls, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('A'));
  const aKey = slotKey(A.b.id!);
  const aBefore = ls.getItem(aKey);
  const D = win('d', A.session.copy());
  eq('B6 duplikát nic neobnoví', await D.b.start(), null);
  eq('B6 duplikát má nové id', D.b.id !== A.b.id && !!D.b.id, true);
  eq('B6 nápověda duplikátu přepsána', D.session.getItem(WINDOW_HINT), D.b.id);
  await D.b.write(bk('D'));
  eq('B6 záloha originálu bajtově beze změny', ls.getItem(aKey), aBefore);
}

// ------------------------------------------------------------------ B7 – the old single key
{
  const legacy = JSON.stringify(bk('Starý formát', memory, { backupId: 'abc123' }));
  const { ls, locks, win } = device({ [LEGACY_KEY]: legacy, 'aidraft.zoom': '1.2' });
  const C = win('c');
  const t = await C.b.start();
  eq('B7 starý klíč se obnoví (bajtově)', JSON.stringify(t?.data), legacy);
  const cId = C.b.id!;
  t!.adopt();
  await C.b.settled();
  // #103: the old single key isn't continued in – copied into this window's (empty) key, then removed.
  eq('B7 okno pokračuje ve vlastním klíči (ne v1)', C.b.id, cId);
  eq('B7 vlastní klíč = starý klíč bajtově; starý klíč smazán; cizí klíč nedotčen', [ls.getItem(slotKey(cId)), ls.getItem(LEGACY_KEY), ls.getItem('aidraft.zoom')], [legacy, null, '1.2']);
  eq('B7 zámek v1 volný, zámek klíče C drží C', [locks.holder(lockName.backup('v1')), locks.holder(lockName.backup(cId))], [undefined, 'c']);
  const D = win('d');
  eq('B7 druhé nové okno nic nedostane', await D.b.start(), null);
  await C.b.write(bk('Nový'));
  eq('B7 C píše do svého klíče, starý klíč znovu nevznikl', [titleOf(JSON.parse(ls.getItem(slotKey(cId))!)), ls.getItem(LEGACY_KEY)], ['Nový', null]);
  eq('B7 nápověda pro reload = vlastní klíč', C.session.getItem(WINDOW_HINT), cId);
}
{
  const { ls, win } = device();
  const B = win('b');
  await B.b.start();
  await B.b.write(bk('B', memory, { dirty: false }));
  // An older version of the app wrote the single key meanwhile (its tab is closed now).
  ls.setItem(LEGACY_KEY, JSON.stringify(bk('v1', memory, { dirty: false })));
  const C = win('c');
  eq('B7b starý klíč a živé B: C obnoví starý klíč', titleOf((await C.b.start())?.data), 'v1');
}

// ------------------------------------------------------------------ B8 – priority: unsaved work before newer saved file
{
  const { locks, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  await A.b.write(bk('Neuložené', memory, { dirty: true }));
  await B.b.write(bk('Soubor', local('s.aidraft.json')));
  locks.crash('a');
  locks.crash('b');
  const C = win('c');
  eq('B8 neuložená práce má přednost před novější', titleOf((await C.b.start())?.data), 'Neuložené');
}

// ------------------------------------------------------------------ B9 – broken entries are skipped, never deleted
{
  const good = JSON.stringify(bk('Dobrá'));
  const broken = { [`${LEGACY_KEY}:x1`]: '{"proj', [`${LEGACY_KEY}:x2`]: 'null', [`${LEGACY_KEY}:x3`]: '[]', [`${LEGACY_KEY}:x4`]: '{"at":"5"}', [`${LEGACY_KEY}:BAD!`]: good };
  const { ls, win } = device({ ...broken, [`${LEGACY_KEY}:ok1`]: good });
  const C = win('c');
  const t = await C.b.start();
  eq('B9 obnoví platnou zálohu', titleOf(t?.data), 'Dobrá');
  t!.adopt();
  eq('B9 poškozené a cizí klíče zůstaly', Object.fromEntries(Object.keys(broken).map((k) => [k, ls.getItem(k)])), broken);
}

// ------------------------------------------------------------------ B10 – quota: previous backup kept, superseded removed
{
  const { ls, locks, win } = device();
  const A = win('a');
  const O = win('o');
  const P = win('p');
  await A.b.start();
  await O.b.start();
  await P.b.start();
  const big = 'x'.repeat(400);
  await O.b.write(bk('Starší soubor', local('s.aidraft.json'), { project: { meta: { title: 'S' }, big } }));
  await P.b.write(bk('Novější soubor', local('s.aidraft.json')));
  await A.b.write(bk('A1'));
  locks.crash('o');
  locks.crash('p');
  const aKey = slotKey(A.b.id!);
  const aBefore = ls.getItem(aKey);
  ls.limit = JSON.stringify(ls.snapshot()).length + 100;
  eq('B10 nevejde se ani po úklidu', await A.b.write(bk('A2', memory, { project: { meta: { title: 'A2' }, big: 'y'.repeat(5000) } })), 'quota');
  eq('B10 předchozí záloha A beze změny', ls.getItem(aKey), aBefore);
  eq('B10 překonaná záloha souboru smazána, novější zůstala', [ls.getItem(slotKey('o2')), titleOf(JSON.parse(ls.getItem(slotKey('p3'))!))], [null, 'Novější soubor']);
  eq('B10 po úklidu se menší záloha vejde', await A.b.write(bk('A3')), 'ok');
}
{
  // The write fits only once the superseded backup is gone: removed, then written in the same call.
  const { ls, locks, win } = device();
  const A = win('a');
  const O = win('o');
  const P = win('p');
  await A.b.start();
  await O.b.start();
  await P.b.start();
  await O.b.write(bk('Starší soubor', local('s.aidraft.json'), { project: { meta: { title: 'S' }, big: 'x'.repeat(3000) } }));
  await P.b.write(bk('Novější soubor', local('s.aidraft.json')));
  await A.b.write(bk('A1'));
  locks.crash('o');
  locks.crash('p');
  ls.limit = JSON.stringify(ls.snapshot()).length + 500;
  eq('B10b zápis uspěje až po úklidu', await A.b.write(bk('A2', memory, { project: { meta: { title: 'A2' }, big: 'y'.repeat(2500) } })), 'ok');
  eq('B10b obsah zapsán, překonaná smazána', [titleOf(JSON.parse(ls.getItem(slotKey(A.b.id!))!)), ls.getItem(slotKey('o2'))], ['A2', null]);
}

// ------------------------------------------------------------------ B11 – cleanup rules
{
  const { ls, locks, win } = device();
  const ws = ['o1', 'o2', 'o3', 'o4', 'l1', 'n1', 'n2'].map((n) => win(n));
  for (const w of ws) await w.b.start();
  await ws[0].b.write(bk('Starý soubor', local('f.aidraft.json')));
  await ws[1].b.write(bk('Bez souboru, uloženo', memory, { dirty: false }));
  await ws[2].b.write(bk('Neodeslané', local('f.aidraft.json'), { pending: true }));
  await ws[3].b.write(bk('Bez souboru, neuloženo', memory));
  await ws[4].b.write(bk('Živé okno, starý', local('g.aidraft.json')));
  await ws[5].b.write(bk('Novější f', local('f.aidraft.json')));
  await ws[6].b.write(bk('Novější g', local('g.aidraft.json')));
  for (const n of ['o1', 'o2', 'o3', 'o4', 'n1', 'n2']) locks.crash(n);
  const keep = ['o2', 'o3', 'o4', 'l1'].map((n) => ws.find((w) => w.name === n)!.b.id!);
  const before = Object.fromEntries(keep.map((id) => [id, ls.getItem(slotKey(id))]));
  const C = win('c');
  const removed = await C.b.cleanup();
  eq('B11 smazána jen překonaná záloha souboru', [removed, ls.getItem(slotKey(ws[0].b.id!))], [1, null]);
  eq('B11 bez souboru, neodeslané a živé okno zůstaly bajtově', Object.fromEntries(keep.map((id) => [id, ls.getItem(slotKey(id))])), before);
}
{
  // The old single key is never removed automatically, even superseded.
  const legacy = JSON.stringify(bk('Starý soubor', local('f.aidraft.json')));
  const { ls, locks, win } = device({ [LEGACY_KEY]: legacy });
  const N = win('n');
  await N.b.start().then((t) => t?.abandon());
  await N.b.write(bk('Novější', local('f.aidraft.json')));
  locks.crash('n');
  const C = win('c');
  eq('B11b úklid starý klíč nesmaže', [await C.b.cleanup(), ls.getItem(LEGACY_KEY)], [0, legacy]);
}
{
  // Taken over and written by another window between the judgement and the removal: kept.
  const { ls, locks, win } = device();
  const O = win('o');
  const N = win('n');
  await O.b.start();
  await N.b.start();
  await O.b.write(bk('Starý', local('f.aidraft.json')));
  await N.b.write(bk('Novější', local('f.aidraft.json')));
  locks.crash('o');
  locks.crash('n');
  const oKey = slotKey(O.b.id!);
  const newer = JSON.stringify(bk('Mezitím přepsáno', local('f.aidraft.json'), { at: 1 }));
  const C = win('c', undefined, {
    wrap: (l) => ({
      request: l.request.bind(l),
      query: async () => {
        ls.setItem(oKey, newer);
        return l.query();
      },
    }),
  });
  await C.b.cleanup();
  eq('B11c záloha změněná mezi posouzením a smazáním zůstala', ls.getItem(oKey), newer);
}

// ------------------------------------------------------------------ B12 – opening failed / overtaken: the backup is let go
{
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('A'));
  const aId = A.b.id!;
  locks.crash('a');
  const before = ls.snapshot();
  const C = win('c');
  const t = await C.b.start();
  t!.abandon();
  await wait(0);
  eq('B12 zámek uvolněn', locks.holder(lockName.backup(aId)), undefined);
  eq('B12 C zůstává ve vlastní nové záloze', C.b.id !== aId && !!C.b.id, true);
  eq('B12 úložiště beze změny', ls.snapshot(), before);
  const D = win('d');
  eq('B12 další okno ji může obnovit', titleOf((await D.b.start())?.data), 'A');
}

// ------------------------------------------------------------------ B13 – another writer in this window's key
{
  const { ls, win } = device();
  const A = win('a');
  await A.b.start();
  const aKey = slotKey(A.b.id!);
  await A.b.write(bk('A1'));
  const foreign = JSON.stringify(bk('Stará verze aplikace'));
  ls.setItem(aKey, foreign);
  eq('B13 zápis po cizím zápisu', await A.b.write(bk('A2')), 'ok');
  eq('B13 cizí obsah zůstal', ls.getItem(aKey), foreign);
  eq('B13 okno přešlo na nový klíč', [A.b.id !== aKey.split(':').pop(), titleOf(JSON.parse(ls.getItem(slotKey(A.b.id!))!))], [true, 'A2']);
}

// ------------------------------------------------------------------ B14 – the file is open in a running window
{
  const { locks, win } = device();
  const A = win('a');
  const B = win('b');
  const E = win('e');
  await A.b.start();
  await B.b.start();
  await E.b.start();
  await A.b.write(bk('Soubor ve starém okně', local('f.aidraft.json'), { pending: true }));
  await B.b.write(bk('Soubor v živém okně', local('f.aidraft.json')));
  await E.b.write(bk('Disk', drive('D1'), { pending: true }));
  locks.crash('a');
  locks.crash('e');
  // A running window edits the Drive file (D-071) without a backup yet.
  void locks.client('z').request(lockName.edit('drive:D1'), {}, () => new Promise(() => undefined));
  await wait(0);
  const C = win('c');
  eq('B14 soubory otevřené jinde se automaticky neobnoví', await C.b.start(), null);
  eq('B14 v seznamu s příznakem', (await C.b.list()).map((b) => [b.title, b.elsewhere]), [
    ['Disk', true],
    ['Soubor ve starém okně', true],
  ]);
}

// ------------------------------------------------------------------ B15 – Hub: take, discard, read
{
  const { ls, locks, win } = device();
  const A = win('a');
  const C = win('c');
  await A.b.start();
  await C.b.start();
  await A.b.write(bk('A'));
  const aId = A.b.id!;
  eq('B15 živé okno nejde zahodit', await C.b.discard(aId), 'changed');
  eq('B15 živé okno nejde převzít', await C.b.take(aId), null);
  locks.crash('a');
  eq('B15 Stáhnout čte obsah', titleOf(C.b.read(aId)), 'A');
  const D = win('d');
  await D.b.start().then((t) => t?.abandon());
  await wait(0);
  const t = await D.b.take(aId);
  eq('B15 převzato oknem D', titleOf(t?.data), 'A');
  eq('B15 C ji teď nepřevezme ani nezahodí', [await C.b.take(aId), await C.b.discard(aId)], [null, 'changed']);
  t!.abandon();
  await wait(0);
  eq('B15 Zahodit po uvolnění', await C.b.discard(aId), 'done');
  eq('B15 smazáno', ls.getItem(slotKey(aId)), null);
  await wait(0);
  eq('B15 Zahodit neexistující', await C.b.discard(aId), 'done');
}
{
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('Viděná v Hubu'));
  const aId = A.b.id!;
  const seen = describe(aId, JSON.parse(ls.getItem(slotKey(aId))!)).at;
  locks.crash('a');
  // Another window took it over, wrote new work into it and ended – the Hub still shows the old card.
  ls.setItem(slotKey(aId), JSON.stringify(bk('Nová práce')));
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  const after = ls.getItem(slotKey(aId));
  eq('B15b Zahodit podle zastaralé karty nic nesmaže', [await C.b.discard(aId, seen), ls.getItem(slotKey(aId))], ['changed', after]);
  await wait(0);
  eq('B15b Zahodit s aktuálním časem smaže', await C.b.discard(aId, describe(aId, JSON.parse(after!)).at), 'done');
}

// ------------------------------------------------------------------ B16 – Hub restore: the window's previous backup
{
  const { ls, locks, win } = device();
  const A = win('a');
  const X = win('x');
  const C = win('c');
  await A.b.start();
  await X.b.start();
  await C.b.start();
  await A.b.write(bk('A'));
  await X.b.write(bk('X'));
  await C.b.write(bk('C soubor', local('c.aidraft.json')));
  const cOld = C.b.id!;
  locks.crash('a');
  locks.crash('x');
  const t = await C.b.take(A.b.id!);
  t!.adopt();
  eq('B16 předchozí záloha souboru odstraněna', ls.getItem(slotKey(cOld)), null);
  await C.b.write(bk('C bez souboru'));
  const t2 = await C.b.take(X.b.id!);
  const cMem = C.b.id!;
  t2!.adopt();
  await wait(0);
  eq('B16 předchozí záloha bez souboru zůstala (opuštěná, v Hubu)', titleOf(JSON.parse(ls.getItem(slotKey(cMem))!)), 'C bez souboru');
  const E = win('e');
  eq('B16 je v seznamu', (await E.b.list()).map((b) => b.title), ['C bez souboru']);
}
{
  const { ls, locks, win } = device();
  const A = win('a');
  const C = win('c');
  await A.b.start();
  await C.b.start();
  await A.b.write(bk('A'));
  await C.b.write(bk('C neuložené změny souboru', local('c.aidraft.json'), { pending: true }));
  const cOld = C.b.id!;
  const before = ls.getItem(slotKey(cOld));
  locks.crash('a');
  (await C.b.take(A.b.id!))!.adopt();
  eq('B16b předchozí záloha s neuloženými změnami souboru zůstala', ls.getItem(slotKey(cOld)), before);
}
{
  // The Hub lists only work that isn't anywhere else; a saved file's backup is not listed.
  const { locks, win } = device();
  const ws = ['s', 'p', 'm'].map((n) => win(n));
  for (const w of ws) await w.b.start();
  await ws[0].b.write(bk('Uložený soubor', local('s.aidraft.json')));
  await ws[1].b.write(bk('Neodeslané', local('p.aidraft.json'), { pending: true }));
  await ws[2].b.write(bk('Bez souboru', memory, { dirty: false }));
  for (const n of ['s', 'p', 'm']) locks.crash(n);
  const E = win('e');
  eq('B16c Hub: jen neuložená práce a projekty bez souboru', (await E.b.list()).map((b) => b.title), ['Neodeslané', 'Bez souboru']);
}

// ------------------------------------------------------------------ B17 – before start / without Web Locks / blocked storage
{
  const { ls, win } = device();
  const A = win('a');
  eq('B17 zápis před startem nic nezapíše', [await A.b.write(bk('A')), ls.snapshot()], ['off', {}]);
}
{
  const legacy = JSON.stringify(bk('Jediný'));
  const { ls, win } = device({ [LEGACY_KEY]: legacy });
  const A = win('a', undefined, { noLocks: true });
  const B = win('b', undefined, { noLocks: true });
  eq('B17 bez zámků: obnoví jediný klíč', JSON.stringify((await A.b.start())?.data), legacy);
  await B.b.start();
  await A.b.write(bk('A'));
  await B.b.write(bk('B'));
  eq('B17 bez zámků: dnešní chování (jeden klíč, poslední zápis)', [Object.keys(ls.snapshot()), titleOf(JSON.parse(ls.getItem(LEGACY_KEY)!))], [[LEGACY_KEY], 'B']);
  eq('B17 bez zámků: Hub nic neukáže, nic nemaže', [await A.b.list(), await A.b.discard('v1'), await A.b.cleanup()], [[], 'changed', 0]);
}
{
  const { ls, win } = device();
  ls.broken = true;
  const A = win('a');
  eq('B17 zablokované úložiště: start bez chyby', await A.b.start(), null);
  eq('B17 zablokované úložiště: zápis bez výjimky', await A.b.write(bk('A')), 'quota');
}

{
  // Web Locks there, but every request refused: the single key as before – never no backup at all.
  const { ls, win } = device();
  const A = win('a', undefined, {
    wrap: (l) => ({ request: () => Promise.reject(new Error('refused')), query: l.query.bind(l) }),
  });
  eq('B17b zámky odmítnuty: start bez chyby', await A.b.start(), null);
  eq('B17b zámky odmítnuty: zápis do jediného klíče', [await A.b.write(bk('A')), Object.keys(ls.snapshot())], ['ok', [LEGACY_KEY]]);
}

{
  // #66: Web Locks refuse the window, the single key holds work – restored at startup (as without Web Locks),
  // never overwritten unseen by the first write.
  const legacy = JSON.stringify(bk('Práce', drive('dX'), { pending: true }));
  const { ls, win } = device({ [LEGACY_KEY]: legacy });
  const A = win('a', undefined, {
    wrap: (l) => ({ request: () => Promise.reject(new Error('refused')), query: l.query.bind(l) }),
  });
  const t = await A.b.start();
  eq('B17c zámky odmítnuty, jediný klíč s prací: start ho vrátí jako vlastní, nic nezměněno', [JSON.stringify(t?.data) === legacy, t?.own, A.b.supported, ls.getItem(LEGACY_KEY) === legacy], [true, true, false, true]);
}

{
  // #66: Web Locks refused and the single key changed lately – not by this tab: another window may still write it
  const refuse = (l: LockApi): LockApi => ({ request: () => Promise.reject(new Error('refused')), query: l.query.bind(l) });
  const legacy = JSON.stringify(bk('Cizí', memory, { at: Date.now() - 60_000 }));
  const { ls, win } = device({ [LEGACY_KEY]: legacy });
  const A = win('a', undefined, { wrap: refuse });
  const t = await A.b.start();
  eq('B17d čerstvý jediný klíč, zámky odmítnuty: jako cizí (kopie), nic nezměněno', [t?.foreign, t?.own, ls.getItem(LEGACY_KEY) === legacy], [true, false, true]);
  await A.b.write(bk('Moje', memory, { at: Date.now() }));
  eq('B17d po zápisu okno zná jediný klíč jako svůj (nápověda pro reload)', A.session.getItem(WINDOW_HINT), 'v1');
  const R = win('a2', A.session.copy(), { wrap: refuse });
  eq('B17d reload téhož okna: čerstvý jediný klíč je vlastní', [(await R.b.start())?.foreign ?? false, titleOf((await R.b.start())?.data)], [false, 'Moje']);
  const { win: win2 } = device({ [LEGACY_KEY]: JSON.stringify(bk('Starý', memory, { at: Date.now() - 11 * 60_000 })) });
  eq('B17d starší než 10 min: vlastní jako dosud', (await win2('b', undefined, { wrap: refuse }).b.start())?.foreign ?? false, false);
}

// ------------------------------------------------------------------ B18 – own backup could not be opened after a reload
{
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  const aId = A.b.id!;
  await A.b.write(bk('Vlastní'));
  const before = ls.getItem(slotKey(aId));
  locks.crash('a');
  const A2 = win('a2', A.session);
  const t = await A2.b.start();
  eq('B18 vlastní záloha', t?.own, true);
  t!.abandon();
  await A2.b.write(bk('Něco jiného'));
  eq('B18 okno přešlo na nový klíč', A2.b.id !== aId && !!A2.b.id, true);
  eq('B18 vlastní záloha zůstala bajtově', ls.getItem(slotKey(aId)), before);
  await wait(0);
  const E = win('e');
  eq('B18 je opuštěná (Hub)', (await E.b.list()).map((b) => b.title), ['Vlastní']);
}

// ------------------------------------------------------------------ B19 – a time the Hub can show
eq('B19 nesmyslný čas = neznámý', [describe('x', bk('a', memory, { at: 1e20 })).at, describe('x', bk('a', memory, { at: -5 })).at, describe('x', bk('a', memory, { at: 1700000000000 })).at], [0, 0, 1700000000000]);

// ------------------------------------------------------------------ B20 – the Hub's list unchanged (#67)
{
  const a = describe('x1', bk('A', local('f.aidraft.json'), { pending: true }));
  const b = describe('x2', bk('B'));
  eq('B20 stejné seznamy', sameBackups([a, b], [{ ...a }, { ...b }]), true);
  eq('B20 prázdné', sameBackups([], []), true);
  eq('B20 jiné pořadí', sameBackups([a, b], [b, a]), false);
  eq('B20 jiná délka', [sameBackups([a, b], [a]), sameBackups([a], [a, b])], [false, false]);
  const changed: Record<keyof BackupInfo, unknown> = { id: 'x9', at: 1, title: 'Jiný', kind: 'drive', locKey: 'drive:Z', fileName: 'g', unsaved: false, guest: true, elsewhere: true, here: true, recent: true, owner: 'uX', place: true, gone: true, unopened: true, left: true };
  for (const k of Object.keys(changed) as (keyof BackupInfo)[]) eq(`B20 změna ${k}`, sameBackups([a, b], [{ ...a, [k]: changed[k] }, b]), false);
}

// ------------------------------------------------------------------ B21 – „Zahodit“ refused while its file is open in another window (#67)
const forever = () => new Promise<void>(() => undefined);
/** Holds a lock as client `who` until the returned function is called. */
const holdAs = (locks: FakeLockHub, who: string, name: string) => {
  let release!: () => void;
  void locks.client(who).request(name, {}, () => new Promise<void>((r) => (release = r)));
  return () => release();
};
{
  // a: its own backup's lock (held by discard itself) never counts as a running window.
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('Pád', local('f.aidraft.json'), { pending: true }));
  const aId = A.b.id!;
  locks.crash('a');
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  eq('B21a nikde otevřený: v seznamu bez příznaků', (await C.b.list()).map((b) => [b.elsewhere, b.here]), [[false, false]]);
  eq('B21a Zahodit projde', [await C.b.discard(aId), ls.getItem(slotKey(aId))], ['done', null]);
}
{
  // b: a running window edits the Drive file (D-071 edit lock).
  const { ls, locks, win } = device();
  const E = win('e');
  await E.b.start();
  await E.b.write(bk('Disk', drive('D1'), { pending: true }));
  const eId = E.b.id!;
  locks.crash('e');
  const release = holdAs(locks, 'z', lockName.edit('drive:D1'));
  await wait(0);
  const C = win('c');
  eq('B21b otevřeno jinde: start ji nepřevezme', await C.b.start(), null);
  const before = ls.getItem(slotKey(eId));
  eq('B21b otevřeno jinde: nezahodí, bajty beze změny', [await C.b.discard(eId), ls.getItem(slotKey(eId))], ['elsewhere', before]);
  await wait(0);
  eq('B21b zámek zálohy po odmítnutí volný', locks.holder(lockName.backup(eId)), undefined);
  release();
  await wait(0);
  eq('B21b po zavření okna zahodí', [await C.b.discard(eId), ls.getItem(slotKey(eId))], ['done', null]);
}
{
  // c: a running window has the local file open (its backup names the file).
  const { ls, locks, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  await A.b.write(bk('Pád', local('f.aidraft.json'), { pending: true }));
  await B.b.write(bk('Živé', local('f.aidraft.json')));
  const aId = A.b.id!;
  locks.crash('a');
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  eq('B21c v seznamu: jiné okno, ne toto', (await C.b.list()).map((b) => [b.elsewhere, b.here]), [[true, false]]);
  const before = ls.getItem(slotKey(aId));
  eq('B21c nezahodí', [await C.b.discard(aId), ls.getItem(slotKey(aId))], ['elsewhere', before]);
  locks.crash('b');
  await wait(0);
  eq('B21c po zavření okna zahodí', await C.b.discard(aId), 'done');
}
{
  // d: the Hub's card is older – the file was opened elsewhere after the list was read.
  const { ls, locks, win } = device();
  const E = win('e');
  await E.b.start();
  await E.b.write(bk('Disk', drive('D2'), { pending: true }));
  const eId = E.b.id!;
  locks.crash('e');
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  const card = (await C.b.list())[0];
  eq('B21d karta bez příznaku', card.elsewhere, false);
  holdAs(locks, 'z', lockName.edit('drive:D2'));
  await wait(0);
  const before = ls.getItem(slotKey(eId));
  eq('B21d zastaralá karta: nezahodí', [await C.b.discard(eId, card.at), ls.getItem(slotKey(eId))], ['elsewhere', before]);
}
{
  // e: decided under the backup's lock – no window takes it over meanwhile.
  const { locks, win } = device();
  const E = win('e');
  await E.b.start();
  await E.b.write(bk('Disk', drive('D3'), { pending: true }));
  const eId = E.b.id!;
  locks.crash('e');
  const D = win('d');
  await D.b.start().then((t) => t?.abandon());
  let armed = false;
  let during: unknown = 'not called';
  let holder: string | undefined;
  const C = win('c', undefined, {
    wrap: (l) => ({
      request: l.request,
      query: async () => {
        if (armed) {
          armed = false;
          holder = locks.holder(lockName.backup(eId));
          during = await D.b.take(eId);
        }
        return l.query!();
      },
    }),
  });
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  await wait(0);
  armed = true;
  eq('B21e zahodí', await C.b.discard(eId), 'done');
  eq('B21e během kontroly drží zámek C a nikdo ji nepřevezme', [holder, during], ['c', null]);
}
{
  // f: the lock query fails – decided like the card (nothing counts as open).
  const { ls, locks, win } = device();
  const E = win('e');
  await E.b.start();
  await E.b.write(bk('Disk', drive('D4'), { pending: true }));
  const eId = E.b.id!;
  locks.crash('e');
  holdAs(locks, 'z', lockName.edit('drive:D4'));
  let broken = false;
  const C = win('c', undefined, {
    wrap: (l) => ({
      request: l.request,
      query: async () => {
        if (broken) throw new Error('query failed');
        return l.query!();
      },
    }),
  });
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  await wait(0);
  broken = true;
  eq('B21f karta i Zahodit rozhodnou stejně', [(await C.b.list()).map((b) => b.elsewhere), await C.b.discard(eId), ls.getItem(slotKey(eId))], [[false], 'done', null]);
}
{
  // g: unreadable content is never removed.
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('A'));
  const aId = A.b.id!;
  locks.crash('a');
  ls.setItem(slotKey(aId), '{"proj');
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  await wait(0);
  eq('B21g nečitelná záloha se nesmaže', [await C.b.discard(aId), ls.getItem(slotKey(aId))], ['changed', '{"proj']);
}
{
  // h: the file is the project open in THIS window – not „another window“; „Zahodit“ allowed.
  const { ls, locks, win } = device();
  const X = win('x');
  await X.b.start();
  await X.b.write(bk('Pád', local('f.aidraft.json'), { pending: true }));
  await wait(0);
  const xId = X.b.id!;
  locks.crash('x');
  const A = win('a');
  await A.b.start().then((t) => t?.abandon());
  await A.b.write(bk('Tady otevřený', local('f.aidraft.json')));
  await wait(0);
  eq('B21h toto okno, ne jiné', (await A.b.list()).map((b) => [b.elsewhere, b.here]), [[false, true]]);
  eq('B21h Zahodit projde', [await A.b.discard(xId), ls.getItem(slotKey(xId))], ['done', null]);
}
{
  // h2: Drive – this window's own edit lock of its project isn't another window's.
  const { ls, locks, win } = device();
  const X = win('x');
  await X.b.start();
  await X.b.write(bk('Pád', drive('D5'), { pending: true }));
  const xId = X.b.id!;
  locks.crash('x');
  const A = win('a');
  await A.b.start().then((t) => t?.abandon());
  await A.b.write(bk('Tady otevřený', drive('D5')));
  void locks.client('a').request(lockName.edit('drive:D5'), {}, forever);
  await wait(0);
  eq('B21h2 vlastní zámek úprav: toto okno', (await A.b.list()).map((b) => [b.elsewhere, b.here]), [[false, true]]);
  eq('B21h2 Zahodit projde', [await A.b.discard(xId), ls.getItem(slotKey(xId))], ['done', null]);
}
{
  // i: open here AND in another window (a local file may be in several): both, „Zahodit“ refused.
  const { locks, win } = device();
  const X = win('x');
  const B = win('b');
  await X.b.start();
  await B.b.start();
  await X.b.write(bk('Pád', local('f.aidraft.json'), { pending: true }));
  await B.b.write(bk('Živé', local('f.aidraft.json')));
  const xId = X.b.id!;
  locks.crash('x');
  const A = win('a');
  await A.b.start().then((t) => t?.abandon());
  await A.b.write(bk('Tady', local('f.aidraft.json')));
  await wait(0);
  eq('B21i obojí', (await A.b.list()).map((b) => [b.elsewhere, b.here]), [[true, true]]);
  eq('B21i nezahodí', await A.b.discard(xId), 'elsewhere');
}

// ------------------------------------------------------------------ B22 – this window's locks told by clientId (#67, G4)
{
  // a: this window's backup still names the project another window edits now (read-only here, edits taken
  // over there): that window's edit lock is never hidden – „Zahodit“ refused.
  const { ls, locks, win } = device();
  const X = win('x');
  await X.b.start();
  await X.b.write(bk('Pád', drive('Q'), { pending: true }));
  const xId = X.b.id!;
  locks.crash('x');
  holdAs(locks, 'z', lockName.edit('drive:Q'));
  await wait(0);
  const A = win('a');
  await A.b.start().then((t) => t?.abandon());
  await A.b.write(bk('Jen pro čtení', drive('Q')));
  await wait(0);
  eq('B22a jiné okno i toto', (await A.b.list()).map((b) => [b.elsewhere, b.here]), [[true, true]]);
  const before = ls.getItem(slotKey(xId));
  eq('B22a nezahodí', [await A.b.discard(xId), ls.getItem(slotKey(xId))], ['elsewhere', before]);
}
{
  // b: this window's edit lock of a project its backup doesn't name yet: this window, not another one.
  const { ls, locks, win } = device();
  const X = win('x');
  await X.b.start();
  await X.b.write(bk('Pád', drive('Q'), { pending: true }));
  const xId = X.b.id!;
  locks.crash('x');
  const A = win('a');
  await A.b.start().then((t) => t?.abandon());
  await A.b.write(bk('Předchozí', local('p.aidraft.json')));
  void locks.client('a').request(lockName.edit('drive:Q'), {}, forever);
  await wait(0);
  eq('B22b vlastní zámek úprav: toto okno', (await A.b.list()).map((b) => [b.elsewhere, b.here]), [[false, true]]);
  eq('B22b Zahodit projde', [await A.b.discard(xId), ls.getItem(slotKey(xId))], ['done', null]);
}
{
  // c: a backup this window holds (being restored) isn't another window.
  const { locks, win } = device();
  const X = win('x');
  const Y = win('y');
  await X.b.start();
  await Y.b.start();
  await X.b.write(bk('Pád X', local('q.aidraft.json'), { pending: true }));
  await Y.b.write(bk('Pád Y', local('q.aidraft.json'), { pending: true }));
  const xId = X.b.id!;
  const yId = Y.b.id!;
  locks.crash('x');
  locks.crash('y');
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  const t = await C.b.take(yId);
  eq('B22c Y převzatá', locks.holder(lockName.backup(yId)), 'c');
  eq('B22c X není otevřená jinde', (await C.b.list()).map((b) => [b.title, b.elsewhere]), [['Pád X', false]]);
  eq('B22c X jde zahodit', await C.b.discard(xId), 'done');
  t!.abandon();
}
{
  // d: the browser doesn't report clientId: the project in this window's backup is this window's (as before).
  const { ls, locks, win } = device();
  const X = win('x');
  await X.b.start();
  await X.b.write(bk('Pád', drive('Q'), { pending: true }));
  const xId = X.b.id!;
  locks.crash('x');
  const A = win('a', undefined, {
    wrap: (l) => ({
      request: l.request,
      query: async () => {
        const q = await l.query!();
        return { held: (q.held ?? []).map((h) => ({ name: h.name })), pending: q.pending };
      },
    }),
  });
  await A.b.start().then((t) => t?.abandon());
  await A.b.write(bk('Tady', drive('Q')));
  void locks.client('a').request(lockName.edit('drive:Q'), {}, forever);
  await wait(0);
  eq('B22d bez clientId: toto okno', (await A.b.list()).map((b) => [b.elsewhere, b.here]), [[false, true]]);
  eq('B22d Zahodit projde', [await A.b.discard(xId), ls.getItem(slotKey(xId))], ['done', null]);
}

// ==================================================================== #103 – the old single key: written without a lock
const T = 1_700_000_000_000;
const N = LEGACY_RECENT_MS;
const legacyAt = (at: number | undefined, title = 'Starý') => JSON.stringify(bk(title, memory, { at }));

// ------------------------------------------------------------------ B23 – „recent“: the boundaries, decided at discard time
for (const [name, at, exp] of [
  ['now−(N−1)', T - (N - 1), 'recent'],
  ['now−N', T - N, 'done'],
  ['now+(N−1) (hodiny posunuté)', T + (N - 1), 'recent'],
  ['now+N', T + N, 'done'],
  ['now+1 den', T + 86_400_000, 'done'],
  ['bez času', undefined, 'done'],
  ['nesmyslný čas', 1e20, 'done'],
] as const) {
  const raw = legacyAt(at);
  const { ls, locks, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = T;
  const C = win('c');
  const seen = describe('v1', JSON.parse(raw) as BackupData).at;
  const r = await C.b.discard('v1', seen);
  await wait(0);
  eq(`B23 ${name}: ${exp}`, [r, ls.getItem(LEGACY_KEY) === raw, locks.holder(lockName.backup('v1'))], [exp, exp === 'recent', undefined]);
}
{
  // z: a clock near zero – a missing time is unknown, never recent.
  const raw = legacyAt(undefined);
  const { ls, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = 60_000;
  const C = win('c');
  eq('B23z bez času u hodin blízko nuly: zahodí se', [await C.b.discard('v1', 0), ls.getItem(LEGACY_KEY)], ['done', null]);
}
{
  // t: the card drawn while recent, clicked after N: the time at discard decides.
  const raw = legacyAt(T - 1000);
  const { ls, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = T;
  const C = win('c');
  eq('B23t v seznamu recent', (await C.b.list()).map((b) => [b.id, b.recent]), [['v1', true]]);
  time.now = T - 1000 + N;
  eq('B23t po N minutách: zahodí se', [await C.b.discard('v1', T - 1000), ls.getItem(LEGACY_KEY)], ['done', null]);
}
eq('B23f predikát: jen v1', [recentLegacy('v1', T, T), recentLegacy('abc', T, T), recentLegacy('v1', 0, 1000)], [true, false, false]);

// ------------------------------------------------------------------ B24 – startup never takes over a recent old key
{
  const raw = legacyAt(T - 5000, 'Běží');
  const { ls, locks, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = T;
  const before = ls.snapshot();
  const C = win('c');
  eq('B24 recent v1: start nic nepřevezme', await C.b.start(), null);
  eq('B24 úložiště beze změny, zámek v1 volný', [ls.snapshot(), locks.holder(lockName.backup('v1'))], [before, undefined]);
  eq('B24 v Hubu s příznakem', (await C.b.list()).map((b) => [b.id, b.recent, b.unsaved]), [['v1', true, true]]);
}
{
  // Another abandoned backup is taken instead (the recent old key stays for the Hub).
  const raw = legacyAt(T - 5000, 'Běží');
  const { ls, locks, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = T;
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('Jiná', memory, { at: T - 60 * 60_000 }));
  locks.crash('a');
  const C = win('c');
  eq('B24b převezme jinou opuštěnou zálohu', titleOf((await C.b.start())?.data), 'Jiná');
  eq('B24b v1 bajtově beze změny', ls.getItem(LEGACY_KEY), raw);
}
{
  // An old one (not recent) is taken, copied and removed (as B7, with the clock set).
  const raw = legacyAt(T - N - 1, 'Stará');
  const { ls, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = T;
  const C = win('c');
  const t = await C.b.start();
  t!.adopt();
  await C.b.settled();
  eq('B24c stará v1 převzata do vlastního klíče, v1 smazána', [ls.getItem(slotKey(C.b.id!)), ls.getItem(LEGACY_KEY), C.b.id !== 'v1'], [raw, null, true]);
}

// ------------------------------------------------------------------ B25 – an older tab writes between the card and the click
{
  const old = legacyAt(T - N - 5000);
  const { ls, win, time } = device({ [LEGACY_KEY]: old });
  time.now = T;
  const C = win('c');
  const card = (await C.b.list()).find((b) => b.id === 'v1')!;
  eq('B25 karta: není recent', card.recent, false);
  const fresh = legacyAt(T, 'Právě zapsáno');
  ls.setItem(LEGACY_KEY, fresh);
  eq('B25 Zahodit odmítnuto jako recent; v1 = nové bajty', [await C.b.discard('v1', card.at), ls.getItem(LEGACY_KEY)], ['recent', fresh]);
}

// ------------------------------------------------------------------ B26 – a window refused Web Locks writes the old key
{
  const { ls, win, time } = device();
  time.now = T;
  const F = win('f', undefined, { wrap: (l) => ({ request: () => Promise.reject(new Error('refused')), query: l.query.bind(l) }) });
  await F.b.start();
  await F.b.write(bk('F', memory, { at: T - 2000 }));
  const C = win('c');
  eq('B26 C nepřevezme zálohu okna bez zámků', await C.b.start(), null);
  const f1 = ls.getItem(LEGACY_KEY);
  eq('B26 Zahodit = recent, bajty beze změny', [await C.b.discard('v1', T - 2000), ls.getItem(LEGACY_KEY) === f1], ['recent', true]);
  await F.b.write(bk('F2', memory, { at: T - 1000 }));
  eq('B26 F píše dál do v1; klíč C nevznikl', [titleOf(JSON.parse(ls.getItem(LEGACY_KEY)!)), ls.getItem(slotKey(C.b.id!))], ['F2', null]);
}

// ------------------------------------------------------------------ B27 – taken over, then an older tab writes before adopt
{
  const { ls, win } = device();
  const C = win('c');
  await C.b.start();
  const cId = C.b.id!;
  const legacy = legacyAt(2000);
  ls.setItem(LEGACY_KEY, legacy);
  const t = await C.b.take('v1');
  const other = legacyAt(3000, 'Starší karta');
  ls.setItem(LEGACY_KEY, other);
  t!.adopt();
  await C.b.settled();
  eq('B27 v1 = zápis starší karty (nesmazán); kopie = co se četlo pod zámkem', [ls.getItem(LEGACY_KEY), ls.getItem(slotKey(cId)), C.b.id], [other, legacy, cId]);
  await C.b.write(bk('C'));
  eq('B27 C nepíše do v1', [ls.getItem(LEGACY_KEY), titleOf(JSON.parse(ls.getItem(slotKey(cId))!))], [other, 'C']);
}

// ------------------------------------------------------------------ B28 – no room for the copy: the window continues in v1 (as before)
{
  const legacy = legacyAt(2000);
  const { ls, locks, win } = device({ [LEGACY_KEY]: legacy });
  ls.limit = LEGACY_KEY.length + legacy.length + 20;
  const C = win('c');
  const t = await C.b.start();
  const cId = C.b.id!;
  t!.adopt();
  await C.b.settled();
  eq('B28 kvóta: okno pokračuje v v1, v1 bajtově, žádný jiný klíč', [C.b.id, ls.getItem(LEGACY_KEY) === legacy, Object.keys(ls.snapshot())], ['v1', true, [LEGACY_KEY]]);
  eq('B28 zámek v1 drží C, nový klíč uvolněn', [locks.holder(lockName.backup('v1')), locks.holder(lockName.backup(cId))], ['c', undefined]);
  eq('B28 zápis jde do v1', [await C.b.write(bk('Malý')), titleOf(JSON.parse(ls.getItem(LEGACY_KEY)!))], ['ok', 'Malý']);
}

// ------------------------------------------------------------------ B29 – two windows start together: v1 copied exactly once
{
  const legacy = legacyAt(2000);
  const { ls, locks, win } = device({ [LEGACY_KEY]: legacy });
  const C = win('c');
  const D = win('d');
  const [tc, td] = await Promise.all([C.b.start(), D.b.start()]);
  eq('B29 převezme právě jedno okno', [!!tc, !!td].filter(Boolean).length, 1);
  const t = tc ?? td!;
  const X = tc ? C : D;
  t.adopt();
  await X.b.settled();
  const values = Object.values(ls.snapshot());
  eq('B29 obsah v1 právě jednou, v1 smazán, zámek v1 volný', [values.filter((v) => v === legacy).length, ls.getItem(LEGACY_KEY), locks.holder(lockName.backup('v1'))], [1, null, undefined]);
  eq('B29 druhé okno kopii nevidí (živé okno)', (await (tc ? D : C).b.list()).length, 0);
}

// ------------------------------------------------------------------ B30 – Hub „Obnovit“ of v1 while this window's own backup holds unsaved work
{
  const { ls, locks, win } = device();
  const C = win('c');
  await C.b.start();
  await C.b.write(bk('C neuloženo'));
  const cOld = C.b.id!;
  const own = ls.getItem(slotKey(cOld));
  const legacy = legacyAt(2000);
  ls.setItem(LEGACY_KEY, legacy);
  const t = await C.b.take('v1');
  t!.adopt();
  await C.b.settled();
  const cNew = C.b.id!;
  eq('B30 nový třetí klíč (ne předchozí, ne v1)', [cNew !== cOld, cNew !== 'v1'], [true, true]);
  eq('B30 předchozí záloha bajtově, kopie v1 v novém klíči, v1 smazán', [ls.getItem(slotKey(cOld)) === own, ls.getItem(slotKey(cNew)), ls.getItem(LEGACY_KEY)], [true, legacy, null]);
  eq('B30 zámky: nový drží C, předchozí a v1 volné', [locks.holder(lockName.backup(cNew)), locks.holder(lockName.backup(cOld)), locks.holder(lockName.backup('v1'))], ['c', undefined, undefined]);
  const E = win('e');
  eq('B30 v Hubu jen předchozí neuložená záloha', (await E.b.list()).map((b) => b.title), ['C neuloženo']);
}

// ------------------------------------------------------------------ B31 – after the takeover: no extra key, a reload finds it
{
  const legacy = legacyAt(2000);
  const { ls, locks, win } = device({ [LEGACY_KEY]: legacy });
  const C = win('c');
  const t = await C.b.start();
  t!.adopt();
  await C.b.settled();
  const cId = C.b.id!;
  eq('B31 zápis ok, počet klíčů stejný (cizí zápis se nehlásí)', [await C.b.write(bk('Dál')), Object.keys(ls.snapshot())], ['ok', [slotKey(cId)]]);
  locks.crash('c');
  const C2 = win('c2', C.session);
  const r = await C2.b.start();
  eq('B31 reload: vlastní záloha', [r?.own, titleOf(r?.data), C2.b.id], [true, 'Dál', cId]);
}

// ------------------------------------------------------------------ B32 – other backups: no 10-minute rule
{
  const { ls, locks, win, time } = device();
  time.now = T;
  const A = win('a');
  const X = win('x');
  await A.b.start();
  await X.b.start();
  await A.b.write(bk('A', memory, { at: T - 1000 }));
  await X.b.write(bk('X', memory, { at: T - 500, dirty: true }));
  const xId = X.b.id!;
  locks.crash('a');
  locks.crash('x');
  const C = win('c');
  const t = await C.b.start();
  eq('B32 čerstvá běžná záloha se při startu převezme', !!t, true);
  t!.abandon();
  await wait(0);
  eq('B32 bez příznaku recent', (await C.b.list()).map((b) => b.recent), [false, false]);
  eq('B32 Zahodit projde', [await C.b.discard(xId, T - 500), ls.getItem(slotKey(xId))], ['done', null]);
}

// ------------------------------------------------------------------ B33 – without Web Locks: the single key as before
{
  const legacy = legacyAt(2000);
  const { ls, win } = device({ [LEGACY_KEY]: legacy });
  const C = win('c', undefined, { noLocks: true });
  const t = await C.b.start();
  t!.adopt();
  await C.b.settled();
  eq('B33 bez zámků: v1 zůstává, žádný klíč okna', [ls.getItem(LEGACY_KEY) === legacy, Object.keys(ls.snapshot())], [true, [LEGACY_KEY]]);
}

// ------------------------------------------------------------------ B34 – the Hub: „Zahodit“ only checks again while blocked
eq('B34 discardBlock', [discardBlock({ elsewhere: true, recent: true }), discardBlock({ elsewhere: false, recent: true }), discardBlock({ elsewhere: false, recent: false })], ['elsewhere', 'recent', null]);

// ------------------------------------------------------------------ B35 – G4: a reload of a window that continued in v1 (no room for the copy)
{
  const legacy = legacyAt(T - N - 1);
  const { ls, locks, win, time } = device({ [LEGACY_KEY]: legacy });
  time.now = T;
  ls.limit = LEGACY_KEY.length + legacy.length + 20;
  const C = win('c');
  const t = await C.b.start();
  t!.adopt();
  await C.b.settled();
  eq('B35 okno v v1 (kopie se nevešla)', C.b.id, 'v1');
  await C.b.write(bk('Moje práce', memory, { at: T - 1000 }));
  const mine = ls.getItem(LEGACY_KEY);
  locks.crash('c');
  const C2 = win('c2', C.session);
  const r = await C2.b.start();
  eq('B35 reload: vlastní práce z v1 (i čerstvá), označená jako vlastní', [titleOf(r?.data), r?.own], ['Moje práce', true]);
  eq('B35 v1 bajtově beze změny, zámek drží C2', [ls.getItem(LEGACY_KEY) === mine, locks.holder(lockName.backup('v1'))], [true, 'c2']);
  r!.abandon();
}
{
  // A duplicated tab of a window still running in v1: never gets it (the original holds its lock).
  const legacy = legacyAt(T - N - 1);
  const { ls, win, time } = device({ [LEGACY_KEY]: legacy });
  time.now = T;
  ls.limit = LEGACY_KEY.length + legacy.length + 20;
  const C = win('c');
  (await C.b.start())!.adopt();
  await C.b.settled();
  const dup = win('dup', C.session.copy());
  eq('B35b duplikovaná karta v1 nedostane', await dup.b.start(), null);
}

// ------------------------------------------------------------------ B36 – G4: an older tab writes v1 between the list and the takeover at startup
{
  const old = legacyAt(T - N - 5000);
  const { ls, locks, win, time } = device({ [LEGACY_KEY]: old });
  time.now = T;
  const fresh = legacyAt(T - 100, 'Právě píše');
  const C = win('c', undefined, {
    wrap: (l) => ({
      query: l.query.bind(l),
      request: (name, opts, cb) => {
        if (name === lockName.backup('v1')) ls.setItem(LEGACY_KEY, fresh);
        return l.request(name, opts, cb);
      },
    }),
  });
  eq('B36 start nepřevezme v1 zapsanou mezitím', await C.b.start(), null);
  await wait(0);
  eq('B36 v1 = nový zápis, zámek v1 volný', [ls.getItem(LEGACY_KEY), locks.holder(lockName.backup('v1'))], [fresh, undefined]);
}

// ------------------------------------------------------------------ B37 – G4: a write right after adopt (before the copy is done) waits for it
{
  const { ls, locks, win } = device();
  const C = win('c');
  await C.b.start();
  await C.b.write(bk('C neuloženo'));
  const cOld = C.b.id!;
  const own = ls.getItem(slotKey(cOld));
  const legacy = legacyAt(2000);
  ls.setItem(LEGACY_KEY, legacy);
  const t = await C.b.take('v1');
  t!.adopt();
  const w = C.b.write(bk('Obnovený dál'));
  eq('B37 zápis hned po převzetí: ok', await w, 'ok');
  const cNew = C.b.id!;
  eq('B37 zápis v novém klíči, předchozí bajtově, v1 smazán', [cNew !== cOld && cNew !== 'v1', titleOf(JSON.parse(ls.getItem(slotKey(cNew))!)), ls.getItem(slotKey(cOld)) === own, ls.getItem(LEGACY_KEY)], [true, 'Obnovený dál', true, null]);
  eq('B37 zámek v1 volný', locks.holder(lockName.backup('v1')), undefined);
}

// ------------------------------------------------------------------ B38 – G4: another backup taken over right after v1 (before the copy runs)
{
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('X'));
  const xId = A.b.id!;
  locks.crash('a');
  const C = win('c');
  await C.b.start().then((t) => t?.abandon());
  await wait(0);
  await C.b.write(bk('C'));
  const legacy = legacyAt(2000);
  ls.setItem(LEGACY_KEY, legacy);
  const before = Object.keys(ls.snapshot()).length;
  const tv = await C.b.take('v1');
  const tx = await C.b.take(xId);
  tv!.adopt();
  tx!.adopt();
  await C.b.settled();
  await wait(0);
  eq('B38 okno v X; v1 bajtově, zámek v1 volný; žádný nový klíč', [C.b.id, ls.getItem(LEGACY_KEY) === legacy, locks.holder(lockName.backup('v1')), Object.keys(ls.snapshot()).length], [xId, true, undefined, before]);
}

// ------------------------------------------------------------------ B39 – G4: no new key for the copy: the window continues in v1
{
  const { ls, locks, win } = device();
  const C = win('c');
  await C.b.start();
  await C.b.write(bk('C neuloženo'));
  const cOld = C.b.id!;
  // The next ids are taken (c2…c4): newSlot gives up.
  for (const id of ['c2', 'c3', 'c4']) ls.setItem(slotKey(id), 'x');
  const legacy = legacyAt(2000);
  ls.setItem(LEGACY_KEY, legacy);
  (await C.b.take('v1'))!.adopt();
  await C.b.settled();
  eq('B39 okno v v1, v1 bajtově, zámek v1 drží C, předchozí zámek volný', [C.b.id, ls.getItem(LEGACY_KEY) === legacy, locks.holder(lockName.backup('v1')), locks.holder(lockName.backup(cOld))], ['v1', true, 'c', undefined]);
}

// ------------------------------------------------------------------ B40 – a recent v1 of a saved file (nothing unsaved): not taken at startup, so in the Hub
{
  const raw = JSON.stringify(bk('Soubor', local('s.aidraft.json'), { at: T - 1000, pending: false }));
  const { ls, win, time } = device({ [LEGACY_KEY]: raw });
  time.now = T;
  const C = win('c');
  eq('B40 start nepřevezme', await C.b.start(), null);
  eq('B40 v Hubu (recent, uložený soubor)', (await C.b.list()).map((b) => [b.id, b.recent, b.unsaved, b.locKey]), [['v1', true, false, 'local:/doc/AIDraft/x/s.aidraft.json']]);
  eq('B40 bajtově beze změny', ls.getItem(LEGACY_KEY), raw);
  time.now = T - 1000 + N;
  eq('B40 po N minutách: záloha uloženého souboru zase jen pro start (ne v Hubu)', (await C.b.list()).length, 0);
}

// ------------------------------------------------------------------ B41 – a backup told about (#66): left for the Hub at startup
{
  const { ls, locks, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  await A.b.write(bk('Mimo soubor', drive('dF'), { pending: true }));
  await B.b.write(bk('Uložený', local('u.aidraft.json')));
  const xId = A.b.id!;
  locks.crash('a');
  locks.crash('b');
  const x = ls.getItem(slotKey(xId))!;
  const xAt = (JSON.parse(x) as BackupData).at!;
  const C = win('c');
  eq('B41 zapamatováno: {id: at} v samostatném klíči', [C.b.tell(xId, xAt), JSON.parse(ls.getItem(TOLD_KEY)!), C.b.isTold(xId, xAt), C.b.isTold(xId, xAt + 1)], [true, { [xId]: xAt }, true, false]);
  const t = await C.b.start();
  eq('B41 start ohlášenou zálohu nevezme (vezme novější uložený soubor), ohlášená bajtově beze změny, zámek volný', [titleOf(t?.data), ls.getItem(slotKey(xId)) === x, locks.holder(lockName.backup(xId))], ['Uložený', true, undefined]);
  t?.adopt();
  const listed = (await C.b.list()).find((i) => i.id === xId);
  eq('B41 Hub ji dál ukazuje (soubor, neuložené změny)', [listed?.unsaved, listed?.locKey], [true, 'drive:dF']);
  eq('B41 klíč příznaku se mezi zálohy nepočítá', (await C.b.list()).map((i) => i.id), [xId]);
  // Another window wrote it meanwhile (another `at`): told again.
  ls.setItem(slotKey(xId), JSON.stringify({ ...JSON.parse(x), at: xAt + 5 }));
  const D = win('d');
  const t2 = await D.b.start();
  eq('B41 změněná záloha (jiné at) se při startu vezme znovu', [t2?.info.id, t2?.info.at], [xId, xAt + 5]);
  t2?.abandon();
  eq('B41 neznámý čas (0) se nezapamatuje', [C.b.tell(xId, 0), C.b.isTold(xId, 0)], [false, false]);
}
{
  // Told by another window between reading the list and taking the backup's lock: still left (checked under the lock).
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('Mimo soubor', drive('dJ'), { pending: true }));
  const xId = A.b.id!;
  locks.crash('a');
  const xAt = (JSON.parse(ls.getItem(slotKey(xId))!) as BackupData).at!;
  const D = win('d');
  const C = win('c', undefined, {
    wrap: (l) => ({
      query: l.query.bind(l),
      request: (name, opts, cb) => {
        if (name === lockName.backup(xId)) D.b.tell(xId, xAt);
        return l.request(name, opts, cb);
      },
    }),
  });
  const t = await C.b.start();
  await wait(0);
  eq('B41b ohlášeno jiným oknem těsně před převzetím: start ji pod zámkem pustí, zámek volný', [t, locks.holder(lockName.backup(xId))], [null, undefined]);
}
{
  // Not stored (quota, broken value): told again – never an exception, nothing else touched.
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('Mimo soubor', drive('dG'), { pending: true }));
  const xId = A.b.id!;
  locks.crash('a');
  const x = ls.getItem(slotKey(xId))!;
  const xAt = (JSON.parse(x) as BackupData).at!;
  const C = win('c');
  ls.limit = Object.entries(ls.snapshot()).reduce((n, [k, v]) => n + k.length + v.length, 0) + 5;
  eq('B42 plné úložiště: tell vrátí false bez výjimky, nic nezapsáno', [C.b.tell(xId, xAt), ls.getItem(TOLD_KEY), ls.getItem(slotKey(xId)) === x], [false, null, true]);
  ls.limit = null;
  const broken: string[] = [];
  for (const v of ['{', '[]', 'null', '"x"', `{"${xId}":"${xAt}"}`]) {
    ls.setItem(TOLD_KEY, v);
    if (C.b.isTold(xId, xAt)) broken.push(v);
  }
  eq('B42 vadná hodnota příznaku = neohlášeno', broken, []);
  ls.setItem(TOLD_KEY, '{');
  const t = await C.b.start();
  eq('B42 s vadnou hodnotou start zálohu vezme (ohlásí znovu)', t?.info.id, xId);
  t?.abandon();
  await wait(0);
}
{
  // Entries of backups that are gone or changed are dropped (cleanup); a current one stays.
  const { ls, locks, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  await A.b.write(bk('Pryč', drive('dH'), { pending: true }));
  await B.b.write(bk('Zůstane', drive('dI'), { pending: true }));
  const [aId, bId] = [A.b.id!, B.b.id!];
  locks.crash('a');
  locks.crash('b');
  const at = (id: string) => (JSON.parse(ls.getItem(slotKey(id))!) as BackupData).at!;
  const C = win('c');
  C.b.tell(aId, at(aId));
  C.b.tell(bId, at(bId));
  C.b.tell('jinaz1', 7); // a backup that isn't there
  C.b.tell(bId, at(bId) - 1); // an older time of an existing backup…
  eq('B43 starší čas = neohlášeno', C.b.isTold(bId, at(bId)), false);
  C.b.tell(bId, at(bId)); // … replaced by the current one
  eq('B43 Zahodit ohlášenou zálohu', await C.b.discard(aId, at(aId)), 'done');
  await C.b.cleanup();
  eq('B43 úklid: zůstane jen příznak existující zálohy se stejným at', JSON.parse(ls.getItem(TOLD_KEY)!), { [bId]: at(bId) });
  ls.removeItem(slotKey(bId));
  await C.b.cleanup();
  eq('B43 úklid: žádný platný příznak = klíč smazán', ls.getItem(TOLD_KEY), null);
}
{
  // A told entry with an older time of a backup that is still there (changed since) is dropped by cleanup.
  const { ls, locks, win } = device();
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('Změněná', drive('dK'), { pending: true }));
  const id = A.b.id!;
  locks.crash('a');
  const at = (JSON.parse(ls.getItem(slotKey(id))!) as BackupData).at!;
  const C = win('c');
  C.b.tell(id, at - 1);
  await C.b.cleanup();
  eq('B43b úklid: příznak se starším časem existující zálohy smazán', ls.getItem(TOLD_KEY), null);
}

{
  // #507: a file open in another running window (its backup names it, or it holds the Drive edit lock); this window's own and a closed window's don't count.
  const { locks, win } = device();
  const A = win('a');
  const B = win('b');
  await A.b.start();
  await B.b.start();
  await A.b.write(bk('Hlavní', local('hlavni.aidraft.json')));
  await B.b.write(bk('Větev', local('vetev.aidraft.json')));
  const release = holdAs(locks, 'z', lockName.edit('drive:D7'));
  await wait(0);
  const key = (f: string) => `local:/doc/AIDraft/x/${f}`;
  eq('#507 otevřeno jinde: soubor jiného okna ano, vlastní ne, neotevřený ne, Disk upravovaný jinde ano', [await A.b.openElsewhere(key('vetev.aidraft.json')), await A.b.openElsewhere(key('hlavni.aidraft.json')), await A.b.openElsewhere(key('jiny.aidraft.json')), await A.b.openElsewhere('drive:D7')], [true, false, false, true]);
  eq('#507 otevřeno jinde: tentýž soubor zapsaný jinými písmeny a oddělovači', await A.b.openElsewhere('local:\\DOC\\AIDraft\\x\\Vetev.aidraft.json'), true);
  const C = win('c', undefined, {
    wrap: (l) => ({
      request: l.request,
      query: async () => {
        throw new Error('query failed');
      },
    }),
  });
  await C.b.start();
  eq('#507 zámky nejdou zjistit: nevíme (null), ne „neotevřeno“', await C.b.openElsewhere(key('vetev.aidraft.json')), null);
  locks.crash('b');
  release();
  await wait(0);
  eq('#507 okno zavřené: už ne', [await A.b.openElsewhere(key('vetev.aidraft.json')), await A.b.openElsewhere('drive:D7')], [false, false]);
}
// ------------------------------------------------------------------ #584 (D-204) – a colleague's project is its account's only
{
  const { ls, locks, win } = device();
  let who: string | null = 'uA';
  const account = () => who;
  const A = win('a', undefined, { account });
  await A.b.start();
  const id = A.b.id!;
  const guest = (t: string, o: Partial<BackupData> = {}) => bk(t, memory, { guestPid: 'pHost', owner: 'uA', ...o });
  // Signed out: the last state kept in the backup, the window goes on in a new one
  void A.b.write(guest('Starší zápis'));
  const kept = A.b.keepAndLeave(guest('Hostův text'));
  eq('#584 odhlášení: poslední stav uložený, okno má novou zálohu', [await kept, titleOf(parseOf(ls, id)), A.b.id !== id, locks.holder(lockName.backup(id)) ?? null], ['ok', 'Hostův text', true, null]);
  who = null;
  eq('#584 odhlášený: nenabídne se, nepřečte, nepřevezme, nezahodí', [await A.b.list(), A.b.read(id), await A.b.take(id), await A.b.discard(id)], [[], null, null, 'changed']);
  who = 'uC';
  eq('#584 jiný účet: totéž', [await A.b.list(), A.b.read(id), await A.b.take(id), await A.b.discard(id), ls.getItem(slotKey(id)) !== null], [[], null, null, 'changed', true]);
  // Startup and a reload of the very window under another account
  const N = win('n', undefined, { account });
  eq('#584 jiný účet po startu: nic k obnovení', await N.b.start(), null);
  const R = win('r', new FakeStorage({ [WINDOW_HINT]: id }), { account });
  eq('#584 jiný účet po načtení stránky: nic, okno v nové záloze, původní beze změny', [await R.b.start(), R.b.id !== id, titleOf(parseOf(ls, id))], [null, true, 'Hostův text']);
  who = 'uA';
  eq('#584 týž účet: v Projektech je zpět', (await A.b.list()).map((b) => [b.id, b.title, b.owner]), [[id, 'Hostův text', 'uA']]);
  const t = await win('s', undefined, { account }).b.start();
  eq('#584 týž účet po startu: obnoví se', titleOf(t?.data), 'Hostův text');
  t!.abandon();
  // Signed out again and again: only the newest one of the same project and account stays
  const B = win('b', undefined, { account });
  await B.b.start({ abandoned: false });
  await B.b.keepAndLeave(guest('Hostův text 2'));
  await B.b.keepAndLeave(guest('Jiný projekt', { guestPid: 'pJiny' }));
  await B.b.keepAndLeave(guest('Odpojená kopie', { guestPid: null }));
  await B.b.keepAndLeave(guest('Odpojená kopie 2', { guestPid: null }));
  await B.b.keepAndLeave(guest('Jiný účet', { owner: 'uB' }));
  await B.b.settled();
  await B.b.cleanup();
  eq('#584 zálohy se nehromadí; odpojené kopie a jiné projekty zůstanou', (await B.b.list()).map((b) => b.title).sort(), ['Hostův text 2', 'Jiný projekt', 'Odpojená kopie', 'Odpojená kopie 2']);
  // Without its account known (an earlier version's backup): nobody's; own work without a file: everybody's
  const X = win('x', undefined, { account });
  await X.b.start({ abandoned: false });
  await X.b.keepAndLeave(bk('Bez účtu', memory, { guestPid: 'pHost' }));
  await X.b.keepAndLeave(bk('Vlastní rozepsaný'));
  await X.b.settled();
  who = null;
  eq('#584 odhlášený vidí dál jen vlastní rozepsaný projekt', (await X.b.list()).map((b) => b.title), ['Vlastní rozepsaný']);
}
{
  // Without Web Locks: the single key of another account is not opened, work kept only there is moved aside
  const { ls, win } = device();
  ls.setItem(LEGACY_KEY, JSON.stringify(bk('Odpojená', memory, { owner: 'uA' })));
  const W = win('w', undefined, { noLocks: true, account: () => 'uC' });
  eq('#584 bez zámků: cizí záloha se neotevře', await W.b.start(), null);
  eq('#584 bez zámků: není kam ji odložit – nepřepíše se', [await W.b.write(bk('Nový')), titleOf(parseBackup(ls.getItem(LEGACY_KEY)))], ['quota', 'Odpojená']);
  const aside: string[] = [];
  let room = false;
  const keepAside = async (d: BackupData & { owner: string | null }) => (room ? (aside.push(`${d.owner}: ${titleOf(d)}`), true) : false);
  const K = win('k', undefined, { noLocks: true, account: () => 'uC', keepAside });
  await K.b.start();
  eq('#584 bez zámků: odložení selhalo – nepřepíše se', [await K.b.write(bk('Nový')), titleOf(parseBackup(ls.getItem(LEGACY_KEY)))], ['quota', 'Odpojená']);
  room = true;
  eq('#584 bez zámků: odložená mezi kopie svého účtu, pak nová záloha', [await K.b.write(bk('Nový')), aside, titleOf(parseBackup(ls.getItem(LEGACY_KEY)))], ['ok', ['uA: Odpojená'], 'Nový']);
  // Signing out: kept aside once – the single key's older state of the same work goes
  const own = bk('Odpojená 2', memory, { owner: 'uC', backupId: 'b2' });
  await K.b.write(own);
  aside.length = 0;
  eq('#584 bez zámků, odhlášení: jedna kopie, starší stav pryč', [await K.b.keepAndLeave(own), aside, ls.getItem(LEGACY_KEY)], ['ok', ['uC: Odpojená 2'], null]);
}
{
  // Its account known only after the start: not offered then, so not replaced by the next project either
  const { ls, win } = device();
  ls.setItem(LEGACY_KEY, JSON.stringify(bk('Odpojená', memory, { owner: 'uA' })));
  let who: string | null = null;
  const aside: (string | null)[] = [];
  const S = win('s', undefined, { noLocks: true, account: () => who, keepAside: async (d) => (aside.push(titleOf(d)), true) });
  await S.b.start();
  who = 'uA';
  eq('#584 bez zámků, přihlášení až po startu: odložená, ne přepsaná', [await S.b.write(bk('Jiný')), aside, await S.b.write(bk('Moje', memory, { owner: 'uA' })), await S.b.write(bk('Další')), aside.length], ['ok', ['Odpojená'], 'ok', 'ok', 1]);
}
{
  // Only a project without a file can be a colleague's; the old single key is never removed as superseded
  eq('#584 záloha souboru patří všem', describe('x', bk('S', { kind: 'local', dir: 'C:/P', file: 'a.aidraft.json' }, { guestPid: 'pHost' })).owner, null);
  const mk = (id: string, at: number) => {
    const data = bk('G', memory, { guestPid: 'pHost', owner: 'uA', at });
    return { info: describe(id, data), data };
  };
  const [old, one, fresh] = [mk(LEGACY_ID, 1), mk('one', 1), mk('two', 2)];
  const all = [old, one, fresh];
  eq('#584 starší kopie jen z vlastních klíčů oken', all.map((e) => supersededGuest(e.data, e.info.at, all)), [false, true, false]);
}
// #706: the changes of a window that is gone were sent meanwhile – every window's list says so.
{
  const at = (id: string, d: BackupData) => ({ [slotKey(id)]: JSON.stringify(d) });
  const unsent = { pending: true, uid: 'u1' };
  const d = device({
    ...at('sent1', bk('Odeslaný', drive('f1'), unsent)),
    ...at('wait1', bk('Čekající', drive('f2'), unsent)),
    ...at('else1', bk('Cizí', drive('f1'), { ...unsent, uid: 'u2' })),
    ...at('loc1', bk('Místní', local('m.aidraft.json'), { pending: true })),
  });
  const before = { ...Object.fromEntries(['sent1', 'wait1', 'else1', 'loc1'].map((id) => [id, d.ls.getItem(slotKey(id))])) };
  const asked: string[] = [];
  let news = 0;
  const opts = { account: () => 'u1', changed: () => void news++, inFile: async (uid: string, fileId: string, _at: number, read: () => Promise<unknown>) => (asked.push(`${uid} ${fileId} ${((await read()) as { meta: { title: string } }).meta.title}`), fileId === 'f1') };
  const [x, y] = [d.win('x706', undefined, opts), d.win('y706', undefined, { ...opts, inFile: async () => false })];
  await x.b.start({ abandoned: false });
  await y.b.start({ abandoned: false });
  const ids = async (w: typeof x) => (await w.b.list()).map((i) => i.id).sort();
  eq('#706 (a window that can’t tell: all of them listed)', await ids(y), ['else1', 'loc1', 'sent1', 'wait1']);
  eq('#706 (chosen by the user just now: listed as it is)', (await x.b.list(false)).map((i) => [i.id, i.unsaved]).sort(), [['else1', true], ['loc1', true], ['sent1', true], ['wait1', true]]);
  eq('#706 the changes reached the file: the card goes', await ids(x), ['else1', 'loc1', 'wait1']);
  eq('#706 … chosen just before that: still known (whether its file is open somewhere)', (await x.b.list(false)).map((i) => i.id).includes('sent1'), true);
  eq('#706 … in every other window too', [await ids(y), news], [['else1', 'loc1', 'wait1'], 1]);
  eq('#706 … asked only for this account’s Drive projects', [...new Set(asked)].sort(), ['u1 f1 Odeslaný', 'u1 f2 Čekající']);
  const was = JSON.parse(before.sent1!) as BackupData;
  eq('#706 … the backup stays, only its mark changed; the others byte for byte', [JSON.parse(d.ls.getItem(slotKey('sent1'))!), ['wait1', 'else1', 'loc1'].every((id) => d.ls.getItem(slotKey(id)) === before[id])], [{ ...was, pending: false, dirty: false }, true]);

  // Written meanwhile by whoever took it over: never touched
  const newer = JSON.stringify(bk('Novější', drive('f3'), unsent));
  const d2 = device(at('race1', bk('Souběh', drive('f3'), unsent)));
  const z = d2.win('z706', undefined, { account: () => 'u1', inFile: async () => (d2.ls.setItem(slotKey('race1'), newer), true) });
  await z.b.start({ abandoned: false });
  await z.b.list();
  eq('#706 changed while it was judged: left as it is', d2.ls.getItem(slotKey('race1')), newer);
  // Held by a running window: not asked
  const d3 = device(at('live1', bk('Živý', drive('f4'), unsent)));
  void d3.locks.client('other').request(lockName.backup('live1'), {}, () => new Promise(() => undefined));
  let judged = 0;
  const v = d3.win('v706', undefined, { account: () => 'u1', inFile: async () => (judged++, true) });
  await v.b.start({ abandoned: false });
  eq('#706 a running window’s backup is its own', [await ids(v), judged], [[], 0]);

  // Told of one file after its save: only that one's; one waiting for its window to be restored is left to it (#369)
  const d5 = device({ ...at('one5', bk('Jedna', drive('f5'), unsent)), ...at('two5', bk('Dvě', drive('f6'), unsent)), 'aidraft.openWindow:one5': 'p' });
  const asked5: string[] = [];
  const u = d5.win('u706', undefined, { account: () => 'u1', inFile: async (_u, f) => (asked5.push(f), true) });
  await u.b.start({ abandoned: false });
  await u.b.noteSent('f7');
  await u.b.noteSent('f5');
  const waited = [...asked5];
  d5.ls.removeItem('aidraft.openWindow:one5');
  await u.b.noteSent('f5');
  const pending = (id: string) => parseBackup(d5.ls.getItem(slotKey(id)))?.pending;
  eq('#706 one file’s: only its backup, never one waiting for its window', [waited, asked5, pending('one5'), pending('two5')], [[], ['f5'], false, true]);

  // A big one: its content is read from the database only when asked for, and its row stays named
  const { project, ...place } = bk('Velký', drive('f8'), unsent);
  const row = 'wbak:abc-big8-x1';
  let reads = 0;
  const big: BigStore = { put: async () => null, get: async () => (reads++, { content: JSON.stringify(project), info: null }), remove: async () => undefined, keys: async () => [row] };
  const d6 = device({ [slotKey('big8')]: JSON.stringify({ big: row, title: 'Velký', ...place }) });
  let yes = false;
  const g = d6.win('g706', undefined, { account: () => 'u1', big, inFile: async (_u, _f, _a, read) => yes && !!(await read()) });
  await g.b.start({ abandoned: false });
  await g.b.noteSent();
  const before8 = reads;
  yes = true;
  await g.b.noteSent();
  const now8 = JSON.parse(d6.ls.getItem(slotKey('big8'))!) as BackupData;
  eq('#706 a big one: read only when compared, its row stays', [before8, reads, now8.big, now8.pending], [0, 1, row, false]);

  // Taken over or discarded: the other windows are told
  let told = 0;
  const d4 = device({ ...at('take1', bk('Převzatý')), ...at('drop1', bk('Zahozený')) });
  const w = d4.win('w706', undefined, { changed: () => void told++ });
  await w.b.start({ abandoned: false });
  const t = await w.b.take('take1');
  const opened = told;
  t!.adopt();
  const adopted = told;
  await w.b.discard('drop1');
  eq('#706 taken over / discarded: told', [opened, adopted, told], [0, 1, 2]);
}
// #731: a window that shows the Projects page learns by itself that another one ended – its card can come.
{
  const d = device();
  let began = 0;
  const A = d.win('ahub', undefined, { began: () => void began++ });
  const B = d.win('bwork', undefined, { began: () => void began++ });
  await A.b.start();
  await B.b.start();
  eq('#731 a window that began tells the others', began, 2);
  let gone = 0;
  const hub = () => A.b.watchWindows(() => void gone++);
  await hub();
  await hub(); // (read again meanwhile: still told once)
  await B.b.write(bk('Slovo a pryč'));
  await wait(40);
  const running = [gone, (await A.b.list()).length];
  d.locks.crash('bwork');
  await wait(40);
  eq('#731 it runs: nothing; closed or crashed: told once, its backup is offered', [running, gone, (await A.b.list()).map((i) => i.title)], [[0, 0], 1, ['Slovo a pryč']]);
  const C = d.win('cnext');
  eq('#731 … its lock is let go: another window may restore it', titleOf((await C.b.start())?.data), 'Slovo a pryč');
  eq('#731 waiting for a window never makes one of it, nor of this one', [(await A.b.list()).length, d.locks.waiters(lockName.backup('ahub1'))], [0, 0]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
