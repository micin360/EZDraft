// Crash-recovery backup per window (issue #50, D-073): every window writes its own key and holds its own
// Web Lock; a new window takes over at most one abandoned backup (atomically), the old single key
// `aidraft.autosave.v1` is one of them and is never deleted, only superseded backups of a file are
// removed automatically, a project without a file never. Several "windows" = WindowBackups over ONE
// fake localStorage and in-memory Web Locks (tests/fakes). The storage is compared byte for byte.
import './offline-setup';
import { FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { BackupData, BackupInfo, describe, LEGACY_KEY, sameBackups, slotKey, WindowBackups, WINDOW_HINT } from '../src/local/backup';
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
  let n = 0;
  const win = (name: string, session = new FakeStorage(), opts: { noLocks?: boolean; wrap?: (l: LockApi) => LockApi } = {}) => {
    const client = locks.client(name);
    const b = new WindowBackups({
      storage: ls,
      session,
      locks: opts.noLocks ? null : opts.wrap ? opts.wrap(client) : client,
      newId: () => `${name.replace(/[^a-z0-9]/g, '')}${++n}`,
      reloadWaitMs: 60,
    });
    return { b, session, name };
  };
  return { ls, locks, win };
}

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
  t!.adopt();
  eq('B7 okno pokračuje v id v1', C.b.id, 'v1');
  eq('B7 zámek v1 drží C', locks.holder(lockName.backup('v1')), 'c');
  const D = win('d');
  eq('B7 druhé nové okno ho nedostane', await D.b.start(), null);
  eq('B7 starý klíč nezmizel, cizí klíč nedotčen', [ls.getItem(LEGACY_KEY), ls.getItem('aidraft.zoom')], [legacy, '1.2']);
  await C.b.write(bk('Nový'));
  eq('B7 C píše do starého klíče (starší verze ho najde)', titleOf(JSON.parse(ls.getItem(LEGACY_KEY)!)), 'Nový');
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
  const changed: Record<keyof BackupInfo, unknown> = { id: 'x9', at: 1, title: 'Jiný', kind: 'drive', locKey: 'drive:Z', fileName: 'g', unsaved: false, guest: true, elsewhere: true, here: true };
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
