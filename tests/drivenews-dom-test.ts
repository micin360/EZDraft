// #828 (D-272): a project on Google Drive saved by another device while it is open here. The real store, outbox, drive.ts
// and the bar against a Drive with state (tests/fakes/drive.ts): one small question, nothing loaded until asked for,
// nothing uploaded by loading, unsent work merged as a save merges it, nothing of either device lost.
import './offline-setup';
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
import { FakeDrive, type FakeFile } from './fakes/drive';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import type { Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { db, setCurrentAccount } = await import('../src/local/db');
const { connectivity, isNetworkError } = await import('../src/local/connectivity');
const { SyncQueue, NotReady, syncQueue } = await import('../src/local/syncqueue');
const { ProjectStore } = await import('../src/store');
const { ProjectLocks } = await import('../src/local/projectlock');
const { newProject, normalizeProject } = await import('../src/types');
const { merge3, sameContent } = await import('../src/local/merge');
const D = await import('../src/cloud/drive');
const L = await import('../src/local/drivelineage');
const { trashState } = await import('../src/cloud/drivetrash');
const { BackCheck, NewsBar, newsText } = await import('../src/drivenews');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
syncQueue.register('drive-save', async () => {
  throw new NotReady('test');
});
const signIn = (uid: string | null) => {
  if (uid) localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid }));
  setCurrentAccount(uid);
};
signIn('u1');
const alerts: string[] = [];
window.alert = (t?: unknown) => void alerts.push(String(t));
D.scaleDriveTimeouts(0.01);

const html = readProjectFile('index.html');
document.body.innerHTML = `${html.match(/<div id="news-banner"[\s\S]*?<\/div>/)![0]}<button id="elsewhere">x</button>`;
const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;

const drive = new FakeDrive();
drive.install();
let n = 0;
let minute = 0;
const file = (texts = ['Jedna.', 'Dva.', 'Tři.']): FakeFile => {
  const p = newProject(texts.map((text, i) => ({ id: `b${i}`, type: 'action' as const, text })));
  p.meta.title = 'Film';
  p.rev = { updatedAt: 1_700_000_000_000, version: 1 };
  return drive.add({ id: `film${++n}`, name: 'Film.aidraft.json', appProperties: { aidraft: 'project' }, content: JSON.stringify(p) });
};
/** The other device: loads what Drive has, writes and saves with its marks (D-230). */
async function other(f: FakeFile, change: (p: Project) => void, marked = true) {
  const p = normalizeProject(JSON.parse(f.content!));
  change(p);
  p.rev = { ...(p.rev ?? {}), updatedAt: Date.now(), version: (p.rev?.version ?? 0) + 1 };
  const content = JSON.stringify(p);
  if (marked) {
    const marks = L.parseMarks(f.appProperties);
    const was = await L.contentId(f.content!);
    const line = L.lineageOf(marks, was);
    const w = L.writerId('other-device', 'u1');
    const h = await L.contentId(content);
    const no = L.nextN(w, marks);
    for (const [k, v] of Object.entries(L.writeMarks(marks, w, { h, n: no, size: content.length, seen: L.joinSeen({ [w]: { n: no, h } }, line.seen), anc: [was, ...line.anc] })))
      if (v === null) delete f.appProperties[k];
      else f.appProperties[k] = v;
  }
  f.content = content;
  f.version += 2;
  f.rev = (f.rev ?? 0) + 1;
  f.modified = new Date(Date.UTC(2026, 11, 28, 12, ++minute)).toISOString();
}
const add = (i: number, t: string) => (p: Project) => void (p.blocks[i].text += ` ${t}`);
const texts = (p: Project | string) => (typeof p === 'string' ? normalizeProject(JSON.parse(p)) : p).blocks.map((b) => b.text);

/** A window: its store and what it shows (merged as main.ts does it). */
function windowOf(locks?: InstanceType<typeof ProjectLocks>) {
  const w = {
    shown: newProject(),
    merges: 0,
    notices: [] as string[],
    copies: 0,
    copyOk: true,
    queue: new SyncQueue({ locks: null, busyMs: () => 5 }),
    changed: () => undefined as void,
  };
  const store = new ProjectStore(
    {
      project: () => JSON.parse(JSON.stringify(w.shown)) as Project,
      changed: () => w.changed(),
      setRev: (rev) => void (w.shown.rev = rev),
      applyMerged: (snapshot, merged) => {
        w.merges++;
        const res = sameContent(w.shown, snapshot) ? null : merge3(snapshot, w.shown, merged);
        w.shown = res ? res.project : merged;
        return res?.report;
      },
      mergeNotice: (t) => void w.notices.push(t),
      saveConflictCopy: async () => (w.copies++, w.copyOk),
    },
    undefined,
    { queue: w.queue, verifyMs: 1_000_000, ...(locks ? { locks } : {}) },
  );
  const open = (id: string) => store.openDrive(id, '', undefined, (c) => void (w.shown = normalizeProject(JSON.parse(c))));
  const type = (i: number, t: string) => {
    w.shown.blocks[i].text += ` ${t}`;
    store.changed();
  };
  const send = async (id: string) => {
    for (let i = 0; i < 20 && (store.pending || (await w.queue.pendingFor('drive-save', id, 'u1')).length); i++) {
      if (store.pending) await store.save();
      await w.queue.flush();
      await wait(5);
    }
  };
  return Object.assign(w, { store, open, type, send });
}
type Win = ReturnType<typeof windowOf>;
/** A window is done with: its outbox (one for the whole device) sends nothing for the others any more. */
const done = (...list: Win[]) =>
  list.forEach((w) =>
    w.queue.register('drive-save', async () => {
      throw new NotReady('test');
    }),
  );
/** The requests something took. */
const asked = async (f: () => Promise<unknown>) => {
  const from = drive.log.length;
  await f();
  return drive.log.slice(from);
};
const uploads = (log: string[]) => log.filter((x) => !x.startsWith('GET')).length;
const news = (w: Win) => (w.store.driveNews ? [w.store.driveNews.at, w.store.driveNews.unsent] : null);

const A = windowOf();

// ------------------------------------------------------------------ 1. no own changes
{
  const f = file();
  await A.open(f.id);
  eq('nothing newer: one question, nothing said', [await asked(() => A.store.checkNewer()), news(A)], [[`GET /drive/v3/files/${f.id}`], null]);
  await other(f, add(0, 'Odjinud.'));
  const media: string[] = [];
  drive.intercept = (_m, url) => (url.searchParams.get('alt') === 'media' ? (media.push('content'), undefined) : undefined);
  const log = await asked(() => A.store.checkNewer());
  eq('saved elsewhere: known by one question, its content not downloaded, nothing changed here', [log.length, media, news(A), texts(A.shown)], [1, [], [Date.parse(f.modified!), false], ['Jedna.', 'Dva.', 'Tři.']]);
  drive.intercept = null;
  const load = await asked(async () => eq('„Načíst“', await A.store.loadNewer(), 'loaded'));
  await wait(20);
  eq('… it is shown, nothing newer any more', [texts(A.shown), news(A), A.store.pending], [['Jedna. Odjinud.', 'Dva.', 'Tři.'], null, false]);
  eq('… nothing uploaded or queued (the devices would offer each other their loading for ever)', [uploads(load), (await A.queue.pendingFor('drive-save', f.id, 'u1')).length, A.notices, A.copies], [0, 0, [], 0]);
  await A.store.checkNewer();
  eq('… asked again: nothing', news(A), null);
  A.type(1, 'Moje.');
  await A.send(f.id);
  eq('the next own save has both, no conflict', [texts(f.content!), A.shown.mergeConflicts ?? []], [['Jedna. Odjinud.', 'Dva. Moje.', 'Tři.'], []]);
  await A.store.checkNewer();
  eq('the own save is not news', news(A), null);
  f.version += 3; // renamed or shared there: the version grows, the content stays
  await A.store.checkNewer();
  eq('… nor a change of the file without its content', news(A), null);
  await other(f, add(2, 'Bez značek.'), false);
  await A.store.checkNewer();
  eq('written by something that leaves no marks: known too', !!news(A), true);
  await A.store.loadNewer();
  eq('… and loaded', [texts(A.shown), news(A)], [['Jedna. Odjinud.', 'Dva. Moje.', 'Tři. Bez značek.'], null]);
}

// ------------------------------------------------------------------ 2. own unsent work
{
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  A.type(1, 'Moje.');
  await A.store.checkNewer();
  eq('unsaved work here: said', news(A)?.[1], true);
  eq('„Načíst“', await A.store.loadNewer(), 'loaded');
  const both = ['Jedna. Odjinud.', 'Dva. Moje.', 'Tři.'];
  eq('… merged by it, nothing newer any more', [texts(A.shown), news(A)], [both, null]);
  await A.send(f.id);
  eq('… both merged, here and on Drive', [texts(A.shown), texts(f.content!), news(A)], [both, both, null]);
}
{
  // The same place changed on both: a conflict, never a silent loss.
  const f = file();
  await A.open(f.id);
  await other(f, (p) => void (p.blocks[0].text = 'Zcela jiná věta z druhého zařízení.'));
  A.shown.blocks[0].text = 'Moje nová věta.';
  A.store.changed();
  await A.store.checkNewer();
  await A.store.loadNewer();
  await A.send(f.id);
  const all = f.content!;
  eq('the same sentence rewritten on both: both texts are in the project', [all.includes('Moje nová věta'), all.includes('druhého zařízení')], [true, true]);
}
{
  // What is queued can't be sent: said why, nothing changed, both texts safe.
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  A.type(1, 'Moje.');
  await A.store.checkNewer();
  drive.intercept = (_m, url) => (url.searchParams.get('alt') === 'media' ? new Response('{}', { status: 500 }) : undefined);
  const e = await A.store.loadNewer().catch((x: Error) => x.message);
  drive.intercept = null;
  eq('unsent work that can’t be sent now: said, it stays', [String(e).includes('nepodařilo odeslat'), texts(A.shown)[1], !!news(A)], [true, 'Dva. Moje.', true]);
  await A.store.loadNewer();
  await A.send(f.id);
  eq('… the next try: both', texts(f.content!), ['Jedna. Odjinud.', 'Dva. Moje.', 'Tři.']);
}

// ------------------------------------------------------------------ 3. changes while it goes on
{
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'První.'));
  await A.store.checkNewer();
  await other(f, add(0, 'Druhá.'));
  await A.store.loadNewer();
  eq('two quick changes elsewhere: the newest one is loaded', [texts(A.shown)[0], news(A)], ['Jedna. První. Druhá.', null]);
}
for (const saved of [false, true]) {
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  let once = true;
  drive.intercept = async (_m, url) => {
    if (once && url.searchParams.get('alt') === 'media') {
      once = false;
      A.type(1, 'Při stahování.');
      if (saved) await A.store.save();
    }
    return undefined;
  };
  await A.store.loadNewer();
  drive.intercept = null;
  await A.send(f.id);
  const both = ['Jedna. Odjinud.', 'Dva. Při stahování.', 'Tři.'];
  eq(`written${saved ? ' and saved' : ''} while it is downloaded: both stay`, [texts(A.shown), texts(f.content!)], [both, both]);
}
{
  // An own save on its way while Drive is asked: the old answer says nothing.
  const f = file();
  await A.open(f.id);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let first = true;
  drive.intercept = async (m) => {
    if (m === 'GET' && first) {
      first = false;
      const answer = new Response(JSON.stringify(drive.view(f)), { headers: { 'Content-Type': 'application/json' } });
      await held;
      return answer;
    }
    return undefined;
  };
  D.scaleDriveTimeouts(1);
  const check = A.store.checkNewer();
  await wait(5);
  A.type(0, 'Moje.');
  await A.send(f.id);
  release();
  await check;
  D.scaleDriveTimeouts(0.01);
  drive.intercept = null;
  eq('an answer from before an own save: not taken for a newer version', [news(A), texts(f.content!)[0]], [null, 'Jedna. Moje.']);
  // Sent by itself (the autosave) before „Načíst“: merged as always, the news go
  await other(f, add(1, 'Odjinud.'));
  await A.store.checkNewer();
  const before = !!news(A);
  A.type(2, 'Další.');
  await A.send(f.id);
  eq('saved without „Načíst“: merged as before, the news are gone', [before, news(A), texts(f.content!)], [true, null, ['Jedna. Moje.', 'Dva. Odjinud.', 'Tři. Další.']]);
}

/** Something done while the content is downloaded. */
const meanwhile = (f: () => unknown) => {
  let once = true;
  drive.intercept = async (_m, url) => {
    if (once && url.searchParams.get('alt') === 'media') {
      once = false;
      await f();
    }
    return undefined;
  };
};
for (const low of [false, true]) {
  // The other device took back what was written here (its content is as an older version this window knows, #117); `low`: an older file put there by hand.
  const f = file();
  await A.open(f.id);
  const old = JSON.parse(f.content!) as Project;
  A.type(0, 'Přidáno.');
  await A.send(f.id);
  await other(f, (p) => void (p.blocks[0].text = 'Jedna.'));
  if (low) f.content = JSON.stringify({ ...old, rev: { updatedAt: 1, version: 0 } });
  await A.store.checkNewer();
  meanwhile(() => A.type(1, 'Moje.'));
  await A.store.loadNewer();
  drive.intercept = null;
  await A.send(f.id);
  eq(`taken back there${low ? ' (an older file)' : ''}, written here meanwhile: both hold`, [texts(A.shown), texts(f.content!)], [['Jedna.', 'Dva. Moje.', 'Tři.'], ['Jedna.', 'Dva. Moje.', 'Tři.']]);
}
{
  // This device's last save was overwritten there; while that is read, a newer one is saved, merged and sent.
  const f = file();
  await A.open(f.id);
  const [old, marks] = [f.content!, { ...f.appProperties }];
  A.type(0, 'Moje první.');
  await A.send(f.id);
  const mine = { ...f.appProperties };
  // (The other one read it before that save: its marks don't name it, the mark of this device stays.)
  f.content = old;
  f.appProperties = marks;
  await other(f, add(2, 'Odjinud.'));
  f.appProperties = { ...mine, ...f.appProperties };
  await A.store.checkNewer();
  // (Drive's marks and content are read, then the newer save goes: the answer is from before it.)
  const [read, was] = [f.content!, JSON.stringify(drive.view(f))];
  D.scaleDriveTimeouts(1);
  const head = L.parseMarks(f.appProperties)?.head?.h === (await L.contentId(read));
  let media = 0;
  drive.intercept = async (m, url) => {
    if (m !== 'GET' || !url.pathname.endsWith(`/${f.id}`)) return undefined;
    const content = url.searchParams.get('alt') === 'media';
    if (content) media++;
    // The last thing it asks: the content, or the marks once more when they name another one.
    if (content !== head || media !== 1) return content ? new Response(read) : undefined;
    drive.intercept = null;
    A.type(1, 'Moje druhá.');
    await A.send(f.id);
    return new Response(content ? read : was, content ? {} : { headers: { 'Content-Type': 'application/json' } });
  };
  await A.store.loadNewer();
  const raced = !drive.intercept;
  drive.intercept = null;
  D.scaleDriveTimeouts(0.01);
  await A.send(f.id);
  eq('an own save overwritten there and newer work sent meanwhile: an older content never goes over it', [raced, texts(f.content!)], [true, ['Jedna. Moje první.', 'Dva. Moje druhá.', 'Tři. Odjinud.']]);
}
{
  // The device couldn't store what it opened: it is shown all the same, so it is not newer.
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  await A.store.loadNewer();
  const key = (await db.docs.toArray()).find((r) => r.key === `base:drive:u1:${f.id}`)!;
  await db.docs.put({ ...key, version: '0', info: undefined, content: JSON.stringify(newProject()) });
  await A.store.checkNewer();
  eq('the base behind what is shown: nothing newer', [!!key, news(A)], [true, null]);
}
{
  // A newer app's version there: nothing is loaded, not said as if it was.
  const f = file();
  await A.open(f.id);
  await other(f, (p) => void (p.rev = { ...p.rev!, lv: 9999, rw: 9999 }));
  f.content = f.content!.replace(/"rev":\{[^}]*\}/, '"rev":{"updatedAt":1800000000000,"version":9,"lv":9999,"rw":9999}');
  A.type(0, 'Moje.');
  await A.store.checkNewer();
  eq('a newer app’s version and unsent work: not loaded', [await A.store.loadNewer(), A.store.newer, texts(A.shown)[0]], ['left', 'found', 'Jedna. Moje.']);
}

// ------------------------------------------------------------------ 4. no network, no access, the trash, another project
{
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  drive.intercept = () => Promise.reject(new TypeError('Failed to fetch'));
  const e = await A.store.loadNewer().catch((x: unknown) => x);
  eq('no network: not loaded, the news and the text stay', [isNetworkError(e), !!news(A), texts(A.shown)[0]], [true, true, 'Jedna.']);
  drive.intercept = () => new Response('{}', { status: 401 });
  const q = await A.store.checkNewer().catch((x: Error) => x.constructor.name);
  eq('access to Drive gone: only an error for who asked, no window', [q, alerts.length], ['DriveAuthError', 0]);
  drive.intercept = null;
  f.trashed = true;
  await A.store.checkNewer();
  const t = await A.store.loadNewer().catch((x: Error) => x.constructor.name);
  eq('in the trash: the question tells it (its own bar), it is not loaded', [trashState(f.id)?.kind, t, texts(A.shown)[0]], ['trash', 'DriveGone', 'Jedna.']);
  f.trashed = false;
  const g = file();
  await A.open(g.id);
  eq('another project: nothing about the one before', news(A), null);
  await other(g, (p) => void (p.share = { pid: 'p1', owner: 'u1' } as unknown as Project['share']));
  await A.store.checkNewer();
  eq('shared live meanwhile: opened anew', await A.store.loadNewer(), 'reopen');
  A.shown.share = { pid: 'p1', owner: 'u1' } as unknown as Project['share'];
  signIn('u2');
  eq('another account: nothing asked or said', [await asked(async () => eq('…', await A.store.checkNewer(), false)), news(A), await A.store.loadNewer()], [[], null, 'left']);
  signIn('u1');
  g.content = 'useknutý {';
  g.rev!++;
  A.shown.share = undefined;
  const d = await A.store.loadNewer().catch((x: Error) => x.constructor.name);
  eq('damaged on Drive: not loaded', [d, texts(A.shown)[0]], ['DriveDamaged', 'Jedna.']);
}

// ------------------------------------------------------------------ own work Drive doesn't take: nothing there is newer for that
{
  const f = file();
  await A.open(f.id);
  const full = (m: string) => (m === 'PATCH' ? new Response(JSON.stringify({ error: { code: 403, message: 'full', errors: [{ reason: 'storageQuotaExceeded' }] } }), { status: 403 }) : undefined);
  drive.intercept = full;
  A.type(0, 'Moje.');
  await A.store.save();
  await A.queue.flush();
  const B = windowOf(); // started again
  await B.open(f.id);
  await B.store.checkNewer();
  eq('unsent work opened again, Drive as it was: nothing newer', [news(B), texts(B.shown)[0], (await B.queue.pendingFor('drive-save', f.id, 'u1')).length], [null, 'Jedna. Moje.', 1]);
  await other(f, add(1, 'Odjinud.'));
  await B.store.checkNewer();
  eq('… really newer: said', news(B)?.[1], true);
  await other(f, add(2, 'Ještě.')); // (and once more, not asked about yet)
  const e = await B.store.loadNewer().catch((x: Error) => x.message);
  eq('… merged here, only the sending is refused: loaded, not newer any more', [e, news(B), texts(B.shown)], ['loaded', null, ['Jedna. Moje.', 'Dva. Odjinud.', 'Tři. Ještě.']]);
  await B.store.checkNewer();
  eq('… nor asked again', news(B), null);
  drive.intercept = null;
  B.queue.retryRefused(0);
  await B.send(f.id);
  eq('… room again: both on Drive', texts(f.content!), ['Jedna. Moje.', 'Dva. Odjinud.', 'Tři. Ještě.']);
  done(B);
}
{
  // Saved again while „Načíst“ merges what was unsent: it goes on with that, no error said
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  A.type(1, 'Moje.');
  await A.store.checkNewer();
  meanwhile(async () => {
    A.type(2, 'Další.');
    await A.store.save();
  });
  const e = await A.store.loadNewer().catch((x: Error) => x.message);
  drive.intercept = null;
  await A.send(f.id);
  const all = ['Jedna. Odjinud.', 'Dva. Moje.', 'Tři. Další.'];
  eq('saved again while it is merged: loaded, everything there', [e, texts(A.shown), texts(f.content!), news(A)], ['loaded', all, all, null]);
}
{
  // „Načíst“ while the save before is being sent: that one ends for the newer save, no error said
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  A.type(1, 'Moje.');
  await A.store.save();
  D.scaleDriveTimeouts(1);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let started = false;
  meanwhile(() => ((started = true), held));
  const sending = A.queue.flush();
  for (let i = 0; i < 200 && !started; i++) await wait(5);
  A.type(2, 'Další.');
  const loading = A.store.loadNewer().catch((x: Error) => x.message);
  await wait(60);
  const queued = (await A.queue.pendingFor('drive-save', f.id, 'u1')).length;
  release();
  const e = await loading;
  await sending;
  drive.intercept = null;
  D.scaleDriveTimeouts(0.01);
  await A.send(f.id);
  const all = ['Jedna. Odjinud.', 'Dva. Moje.', 'Tři. Další.'];
  eq('asked for while an older save is being sent: loaded, everything there', [started, queued > 0, e, texts(A.shown), texts(f.content!)], [true, true, 'loaded', all, all]);
}
{
  // The upload got there, only its answer was lost: the own version is not news
  const f = file();
  await A.open(f.id);
  const send = globalThis.fetch;
  let lost = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = await send(input, init);
    if ((init?.method ?? 'GET') === 'GET' || !String(input).includes('/upload/')) return r;
    lost++;
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;
  A.type(0, 'Moje.');
  await A.store.save();
  await A.queue.flush();
  globalThis.fetch = send;
  const there = texts(f.content!)[0];
  await A.store.checkNewer();
  eq('its own upload whose answer was lost: nothing newer', [lost > 0, there, (await A.queue.pendingFor('drive-save', f.id, 'u1')).length, news(A)], [true, 'Jedna. Moje.', 1, null]);
  connectivity.report(true, undefined, 'drive');
  await A.send(f.id);
}
{
  // Opened with no room in the device at all: there is no base, a newer version is known by what is shown
  const f = file();
  const refuse = (key: unknown) => {
    if (/^(base|cache):drive:/.test(String(key))) throw new Error('QuotaExceededError');
  };
  db.docs.hook('creating', refuse as never);
  await A.open(f.id);
  await A.store.checkNewer();
  const same = news(A);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  db.docs.hook('creating').unsubscribe(refuse as never);
  eq('no base in the device: a newer version is offered, opened anew', [!!(await db.docs.get(`base:drive:u1:${f.id}`)), same, !!news(A), await A.store.loadNewer()], [false, null, true, 'reopen']);
}
for (const saved of [false, true]) {
  // … and written here: nothing to merge against, Drive's version is kept as a project of its own – not said to be loaded
  // (`saved`: it was being sent already, and more was written)
  const f = file();
  const refuse = (key: unknown) => {
    if (/^(base|cache):drive:/.test(String(key))) throw new Error('QuotaExceededError');
  };
  db.docs.hook('creating', refuse as never);
  await A.open(f.id);
  db.docs.hook('creating').unsubscribe(refuse as never);
  await other(f, add(0, 'Jen tam a nikde jinde.'));
  await A.store.checkNewer();
  A.type(1, 'Moje.');
  let sending: Promise<void> | null = null;
  if (saved) {
    await A.store.save();
    meanwhile(async () => {
      A.type(2, 'Další.');
      await A.store.save();
    });
    D.scaleDriveTimeouts(1);
    sending = A.queue.flush();
  }
  const r = await A.store.loadNewer();
  await sending;
  drive.intercept = null;
  D.scaleDriveTimeouts(0.01);
  await A.send(f.id);
  eq(`no base and work written here${saved ? ', being sent already' : ''}: both kept, not said to be loaded`, [r, texts(f.content!)[1], [...drive.files.values()].some((x) => x.content?.includes('Jen tam a nikde jinde.'))], ['left', 'Dva. Moje.', true]);
  await other(f, add(0, 'Znovu.'));
  await A.store.checkNewer();
  A.type(1, 'Zase.');
  eq('… the next version, merged: loaded', [await A.store.loadNewer(), texts(A.shown)[0].endsWith('Znovu.')], ['loaded', true]);
  await A.send(f.id);
}
{
  // Drive's content was read, then an own save was sent: what was read never becomes the base
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  const old = f.content!;
  drive.intercept = async (_m, url) => {
    if (url.searchParams.get('alt') !== 'media') return undefined;
    drive.intercept = null;
    A.type(1, 'Moje.');
    await A.send(f.id);
    return new Response(old);
  };
  D.scaleDriveTimeouts(1);
  const log = await asked(async () => eq('sent while it is being loaded: loaded', await A.store.loadNewer(), 'loaded'));
  D.scaleDriveTimeouts(0.01);
  const base = (await db.docs.get(`base:drive:u1:${f.id}`))?.content as string;
  const n1 = uploads(log);
  await A.send(f.id);
  eq('… the base is what Drive has, nothing uploaded again', [texts(base), texts(f.content!), A.store.pending, n1 > 0], [['Jedna. Odjinud.', 'Dva. Moje.', 'Tři.'], ['Jedna. Odjinud.', 'Dva. Moje.', 'Tři.'], false, true]);
}
{
  // A project just made there and renamed: its version grows, the content is the same
  await A.store.createDrive('Nový film');
  const id = A.store.loc.kind === 'drive' ? A.store.loc.fileId : '';
  drive.files.get(id)!.version += 2;
  await A.store.checkNewer();
  eq('a new project renamed: nothing newer', [!!id, news(A)], [true, null]);
}
{
  // The base behind what is shown; the other device took a paragraph's words back: they don't return by loading
  const f = file();
  await A.open(f.id);
  await other(f, add(0, 'Dočasně.'));
  // Neither the base nor the copy fits into the device's storage (they are written together).
  let refused = 0;
  const refuse = (_mods: unknown, key: unknown) => {
    if (!/^(base|cache):drive:/.test(String(key))) return;
    refused++;
    throw new Error('QuotaExceededError');
  };
  db.docs.hook('updating', refuse as never);
  await A.open(f.id);
  db.docs.hook('updating').unsubscribe(refuse as never);
  const base = (await db.docs.get(`base:drive:u1:${f.id}`))?.content as string;
  await other(f, (p) => void (p.blocks[0].text = 'Jedna.'));
  await A.store.checkNewer();
  const log = await asked(async () => eq('a base behind what is shown: loaded', [texts(A.shown)[0], await A.store.loadNewer()], ['Jedna. Dočasně.', 'loaded']));
  await wait(20);
  eq('what is shown decides, not a base behind it', [refused > 0, texts(base)[0], texts(A.shown)[0], uploads(log), A.store.pending], [true, 'Jedna.', 'Jedna.', 0, false]);
}

// ------------------------------------------------------------------ 5. a window that only reads
{
  const [tabs, bus] = [new FakeLockHub(), new FakeBusHub()];
  const [E, R] = ['edit', 'read'].map((w) => windowOf(new ProjectLocks(tabs.client(w), bus.client(w))));
  const f = file();
  await E.open(f.id);
  await R.open(f.id);
  eq('the second window only reads', [E.store.readOnly, R.store.readOnly], [false, true]);
  await R.store.checkNewer();
  eq('nothing newer', news(R), null);
  await other(f, add(0, 'Odjinud.'));
  await R.store.checkNewer();
  const rows = JSON.stringify(await db.docs.toArray());
  const log = await asked(async () => eq('read-only: offered and loaded the same', [news(R)?.[1], await R.store.loadNewer()], [false, 'loaded']));
  eq('… shown; nothing written on the device or Drive', [texts(R.shown)[0], news(R), uploads(log), JSON.stringify(await db.docs.toArray()) === rows], ['Jedna. Odjinud.', null, 0, true]);
  await R.store.checkNewer();
  eq('… asked again: nothing', news(R), null);
  await E.store.checkNewer();
  eq('the window that edits still has it to load', !!news(E), true);
  await E.store.loadNewer();
  E.type(1, 'Z prvního okna.');
  await E.send(f.id);
  eq('… and saves both', texts(f.content!), ['Jedna. Odjinud.', 'Dva. Z prvního okna.', 'Tři.']);
  await R.store.checkNewer();
  await R.store.loadNewer();
  eq('… which the reading window gets too', texts(R.shown), ['Jedna. Odjinud.', 'Dva. Z prvního okna.', 'Tři.']);
  done(E, R);
}

{
  // Editing handed over: what the window saved itself is not newer
  const [tabs, bus] = [new FakeLockHub(), new FakeBusHub()];
  const [E, R] = ['edit2', 'read2'].map((w) => windowOf(new ProjectLocks(tabs.client(w), bus.client(w))));
  const f = file();
  await E.open(f.id);
  E.type(0, 'Moje.');
  await E.send(f.id);
  await R.open(f.id);
  const took = await R.store.takeOver();
  await R.open(f.id);
  await E.store.checkNewer();
  eq('handed over: its own last save is not news', [took.ok, E.store.readOnly, R.store.readOnly, news(E)], [true, true, false, null]);
  await other(f, add(1, 'Odjinud.'));
  await E.store.checkNewer();
  eq('… another device’s is', !!news(E), true);
  // The other window's work waits in the device: that window merges it, no offer here that never ends
  R.type(2, 'Čeká.');
  await R.store.save();
  await E.store.checkNewer();
  eq('… not while the window that edits has something to send', news(E), null);
  await R.send(f.id);
  {
    // Its last save was sent by the window that took editing over: not news either
    const [E2, R2] = ['edit3', 'read3'].map((w) => windowOf(new ProjectLocks(tabs.client(w), bus.client(w))));
    const g = file();
    await E2.open(g.id);
    drive.intercept = (m) => (m === 'GET' ? undefined : new Response('{}', { status: 500 }));
    E2.type(0, 'Uloženo, neodesláno.');
    await E2.store.save();
    await R2.open(g.id);
    const t2 = await R2.store.takeOver();
    drive.intercept = null;
    await R2.open(g.id);
    await R2.send(g.id);
    await E2.store.checkNewer();
    eq('… its save sent by the window that took over: not news', [t2.ok, E2.store.readOnly, texts(g.content!)[0], news(E2)], [true, true, 'Jedna. Uloženo, neodesláno.', null]);
    done(E2, R2);
  }
  // Work this window lost editing with and that couldn't be kept: never replaced
  await E.store.checkNewer();
  E.shown.blocks[0].text += ' Neuloženo.';
  E.store.pending = true;
  E.store.lockNote = 'lost';
  E.copyOk = false;
  const e = await E.store.loadNewer().catch((x: Error) => x.message);
  eq('unsaved work that can’t be kept as a copy: not replaced', [typeof e === 'string' && e.includes('kopii'), texts(E.shown)[0].endsWith('Neuloženo.')], [true, true]);
  done(E, R);
}

// ------------------------------------------------------------------ 6. the bar
{
  const said: string[] = [];
  new MutationObserver((list) => {
    for (const m of list) for (const x of m.addedNodes) if ((m.target as HTMLElement).dataset?.say) said.push(x.textContent ?? '');
  }).observe(document.body, { childList: true, subtree: true });
  const heard = async () => {
    await wait(400);
    return said.splice(0);
  };
  let left = 0;
  const bar = new NewsBar({ news: () => A.store.driveNews, load: async () => (await A.store.loadNewer()) === 'loaded', errText: (e) => (e as Error).message, left: () => void left++ });
  A.changed = () => bar.render();
  const f = file();
  await A.open(f.id);
  await A.store.checkNewer();
  eq('nothing newer: no bar', $('news-banner').hidden, true);
  await other(f, add(0, 'Odjinud.'));
  await A.store.checkNewer();
  const text = newsText(A.store.driveNews!);
  eq('newer: the bar with the time', [$('news-banner').hidden, $('news-text').textContent, /novější verze projektu \(.*2026.*\)\.$/.test(text)], [false, text, true]);
  A.type(1, 'Moje.');
  eq('… something written here: it says it will be merged', $('news-text').textContent!.includes('sloučí'), true);
  await A.store.checkNewer();
  eq('read once', await heard(), [text]);
  $('news-close').focus();
  $('news-close').click();
  eq('closed: gone, the focus handed back', [$('news-banner').hidden, left], [true, 1]);
  await A.store.checkNewer();
  eq('… the same version is not offered again', [$('news-banner').hidden, await heard()], [true, []]);
  await other(f, add(0, 'Znovu.'));
  await A.store.checkNewer();
  eq('… a newer one is', [$('news-banner').hidden, (await heard()).length], [false, 1]);
  drive.intercept = () => Promise.reject(new TypeError('Failed to fetch'));
  $('news-load').click();
  eq('loading: said on the button, not disabled', [$('news-load').textContent, $('news-load').getAttribute('aria-disabled')], ['Načítám…', 'true']);
  for (let i = 0; i < 100 && $('news-load').getAttribute('aria-disabled') === 'true'; i++) await wait(5);
  eq('… failed: says why, can be tried again', [$('news-text').textContent!.startsWith('Načíst se nepodařilo: '), $('news-load').textContent], [true, 'Načíst']);
  drive.intercept = null;
  connectivity.report(true);
  await heard();
  $('news-load').focus();
  $('news-load').click();
  for (let i = 0; i < 200 && !$('news-banner').hidden; i++) await wait(5);
  await A.send(f.id);
  await settle();
  eq('… loaded: gone, both texts there, the focus handed back', [$('news-banner').hidden, texts(f.content!), left], [true, ['Jedna. Odjinud. Znovu.', 'Dva. Moje.', 'Tři.'], 2]);
  const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  $('news-load').dispatchEvent(ev);
  eq('the mouse on it leaves the caret in the script', ev.defaultPrevented, true);
  A.changed = () => undefined;
}

// ------------------------------------------------------------------ 7. when it asks
{
  let now = 1000;
  let asks = 0;
  let answer: () => Promise<'asked' | 'skipped' | 'offline'> = async () => 'asked';
  let front = true;
  const online: (() => void)[] = [];
  const GAP = 60;
  const c = new BackCheck({ ask: () => (asks++, answer()), lost: () => true, whenOnline: (fn) => (online.push(fn), () => undefined), inFront: () => front }, GAP, () => now);
  const took = async (f: () => void, ms = 0) => {
    const was = asks;
    f();
    await wait(ms + 5);
    return asks - was;
  };
  eq('a return asks once (focus and visibilitychange come together)', await took(() => (c.back(), c.back())), 1);
  eq('nothing is asked by itself later', await took(() => (now += 1000), GAP * 2), 0);
  await took(() => c.back());
  eq('sooner than in a minute: not at once', await took(() => (c.back(), c.back())), 0);
  now += GAP;
  eq('… but once the minute is over', await took(() => undefined, GAP + 20), 1);
  c.back();
  front = false;
  now += GAP;
  eq('… not when the window was left meanwhile', await took(() => undefined, GAP + 20), 0);
  eq('not in front: nothing', await took(() => c.back()), 0);
  front = true;
  answer = async () => 'skipped';
  now += GAP;
  await took(() => c.back());
  eq('nothing to ask about does not use the minute up', await took(() => c.back()), 1);
  answer = async () => 'offline';
  await took(() => c.back());
  answer = async () => 'asked';
  eq('without a connection: once it is back', await took(() => online.pop()!()), 1);
  answer = () => Promise.reject(new Error('Failed to fetch'));
  now += GAP;
  await took(() => c.back());
  now += GAP;
  const again = await took(() => undefined, GAP + 20);
  now += GAP;
  eq('no answer: once more, not again and again', [again, await took(() => undefined, GAP * 2)], [1, 0]);
}

// ------------------------------------------------------------------ 8. how the app uses it
{
  const m = readProjectFile('src/main.ts').replace(/\r\n/g, '\n');
  eq('main.ts: not without access to Drive, not for a live shared project', m.includes("if (!openDriveFile() || state.project.share || !hasDriveAccess()) return 'skipped';"), true);
  eq('main.ts: a project in the trash or shared: no bar', m.includes('return id && !state.project.share && !trashState(id) && !document.body.classList.contains(\'hub-open\') ? store.driveNews : null;'), true);
  eq('main.ts: only a return asks', [(m.match(/backCheck\.back\(\)/g) ?? []).length, (m.match(/checkNewer\(/g) ?? []).length], [2, 1]);
  eq('main.ts: a merge keeps the place on the page', m.includes('editor.keepPlace(() => applyRemoteProject(result, true));'), true);
}
await db.delete();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
