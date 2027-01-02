// Reading collaborators' changes in the cloud controller: a SyncReadError is caught, the last valid
// state is kept, the session keeps running and the next change is read successfully again.
import './offline-setup';
import { fakeEl, fakePage, type FakeEl } from './fakepage';
import { addConflicts, applySharedConflicts, sharedCopyConflict } from '../src/conflicts';
let recordCopies = false;
import * as Y from 'yjs';
import { CollabSession } from '../src/cloud/session';
import { REMOTE_ORIGIN, SyncEngine, SyncReadError } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { imageAddress } from '../src/cloud/doclayout';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { clientId, NO_ACCESS_PEOPLE, NoAccessError, RoleChangedError, SharedGoneError } from '../src/cloud/transport';
import { newProject, normalizeProject, Block, Project } from '../src/types';
import { withWriteLevel, writeLevelOf } from '../src/caps';
import { notCarriedNotice } from '../src/local/merge';
import { layout, moveCards } from '../src/canvas';
import { deleteBeats, setCardTypes } from '../src/story';
import { addLink } from '../src/links';
import { addMoreScene } from '../src/beatscenes';
import { setValue } from '../src/beattags';

// controller.ts reads the Vite environment (cloud config) when it is loaded; the tests run without Vite.
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { readRemoteChanges, REMOTE_READ_FAILED } = await import('../src/cloud/controller');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

class QuietTransport implements Transport {
  async start(h: TransportHandlers) {
    h.status('online');
  }
  send() {}
  presence() {}
  async stop() {}
}

const p = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí.')]);
p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'první', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });

const session = new CollabSession(new QuietTransport(), 'editor', { uid: 'u1', name: 'Eva', photo: null, color: '#000' }, { remote() {}, peers() {}, status() {} });
await session.start(p);

// A colleague's replica of the same document.
const colleague = new SyncEngine();
Y.applyUpdate(colleague.doc, Y.encodeStateAsUpdate(session.engine.doc));
colleague.read(p);
const fromColleague = (change: () => void) => {
  const before = Y.encodeStateVector(session.engine.doc);
  change();
  Y.applyUpdate(session.engine.doc, Y.encodeStateAsUpdate(colleague.doc, before), REMOTE_ORIGIN);
};

// 1. A normal read
const r1 = readRemoteChanges(session, p);
eq('valid changes are read', r1.ok && r1.project.notes.map((n) => n.text), ['první']);
const lastGood = (r1 as { ok: true; project: Project }).project;

// 2. The shared data can't be read: the error is caught and returned, nothing thrown
fromColleague(() => {
  // the colleague adds a note and removes all script elements (so the read falls back to the base)
  colleague.doc.getMap<string>('notes').set('n2', JSON.stringify({ blockId: 's1', text: 'od kolegy' }));
  colleague.blocks.delete(0, colleague.blocks.length);
});
let thrown: unknown = null;
let r2: ReturnType<typeof readRemoteChanges> | null = null;
try {
  // a base without blocks makes the validation itself fail – an unexpected error inside read()
  r2 = readRemoteChanges(session, { ...p, blocks: undefined as unknown as Block[] });
} catch (e) {
  thrown = e;
}
eq('SyncReadError caught (not thrown)', [thrown, r2?.ok], [null, false]);
eq('the error is reported, not swallowed', !!r2 && !r2.ok && r2.error instanceof SyncReadError && /nepodařilo načíst/.test(r2.error.message), true);
eq('user-facing status text explains it', [/kolegů/.test(REMOTE_READ_FAILED), /poslední platnou verzí/.test(REMOTE_READ_FAILED)], [true, true]);

// 3. The last valid synchronised state is kept: pushing the last good project changes nothing
//    (a corrupted shadow would now delete the colleague's new note or write stale data back)
{
  const notesBefore = JSON.stringify([...session.engine.doc.getMap('notes').entries()].sort());
  let updates = 0;
  const count = () => updates++;
  session.engine.doc.on('update', count);
  session.pushData(lastGood);
  session.engine.doc.off('update', count);
  eq('after the failed read nothing is written back', updates, 0);
  eq("colleague's note still in the shared document", JSON.stringify([...session.engine.doc.getMap('notes').entries()].sort()), notesBefore);
}

// 4. The session keeps running: the next read succeeds and includes everything
fromColleague(() => colleague.doc.getMap<string>('notes').set('n3', JSON.stringify({ blockId: 's1', text: 'další změna' })));
const r3 = readRemoteChanges(session, p);
eq('next read succeeds', r3.ok, true);
eq('...and contains all changes made meanwhile', r3.ok && r3.project.notes.map((n) => [n.id, n.text]), [
  ['n1', 'první'],
  ['n2', 'od kolegy'],
  ['n3', 'další změna'],
]);
eq('session still connected', session.isConnected, true);

// 5. Any other (unexpected) error is not swallowed
{
  let rethrown: unknown = null;
  try {
    readRemoteChanges(
      {
        read() {
          throw new TypeError('neočekávaná chyba');
        },
      },
      p,
    );
  } catch (e) {
    rethrown = e;
  }
  eq('non-sync errors are rethrown', [rethrown instanceof TypeError, rethrown instanceof Error && rethrown.message], [true, 'neočekávaná chyba']);
}

await session.stop();

// ==================================================================== the real CloudController
// A minimal stand-in for the page (only what the controller touches) – test-only, no production API.
const els = new Map<string, FakeEl>();
const elById = (id: string) => {
  if (!els.has(id)) els.set(id, fakeEl());
  return els.get(id)!;
};
fakePage(elById);
// Errors thrown on purpose inside the session's timer end up here (they must not be swallowed).
const uncaught: unknown[] = [];
process.on('uncaughtException', (e) => uncaught.push(e));

const { CloudController, REMOTE_APPLY_FAILED, NEWER_SHARED, PLACES_LOOK_MS, putAwayMsg } = await import('../src/cloud/controller');
type Ctrl = InstanceType<typeof CloudController>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
// Every shared map of the document (not a fixed list – a new collection must not be invisible here).
const dump = (doc: Y.Doc) => {
  const out: Record<string, unknown> = {};
  for (const name of [...doc.share.keys()].sort()) {
    if (name === 'blocks') continue;
    for (const [k, v] of doc.getMap(name).entries()) out[`${name}/${k}`] = v;
  }
  out['#blocks'] = doc.getArray('blocks').toJSON();
  return JSON.stringify(Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
};

// The app around the controller: the open project, the editor's blocks, whether showing changes fails.
let local: Project = newProject();
let editorBlocks: Block[] = [];
let failApply = false;
let breakBase = false;
let failLoad = false;
const notCarried: string[] = [];
/** host.leftOver calls (#809). */
let leftOvers = 0;
let readOnly = false;
const conflictCopies: Project[] = [];
/** The account each conflict copy was kept under (#115). */
const copyAccounts: (string | null | undefined)[] = [];
let onLoad: ((p: Project) => void) | null = null;
let loadSharedCalls = 0;
/** #761: was the project loaded said to be the one shown already (loadShared, keepUnsaved)? */
const sameLoads: boolean[] = [];
/** host.keepUnsaved calls (#60): replace = changed in place, text = the project kept open. */
const keptUnsaved: { replace: boolean; text: string }[] = [];
let applyRemoteCalls = 0;
/** Told of a text that went among the alternates (#619). */
const putAway: string[] = [];
/** The `live` flag of the last host.applyRemote (#248: whether the script's Zpět / Znovu stay). */
let lastLive: boolean | undefined;
let failAfterLoad = false;
let conflictOk = true;
/** Why the conflict copy was not kept (main.ts returns it; null = a plain false). */
let conflictError: string | null = null;
let fileChangedCalls = 0;
/** The owner's project file as the store saved it after fileChanged (null = not saved). */
let fileOnDisk: Project | null = null;
let duringConflictCopy: (() => Promise<void>) | null = null;
/** What host.saveCurrent wrote (the file at the project's location) and whether it succeeds. */
const savedFiles: Project[] = [];
let saveOk = true;
let duringSave: (() => Promise<void> | void) | null = null;
/**
 * #33: the autosave after fileChanged comes only later (1.5 s / 5 s in the app) – fileChanged only counts;
 * saveCurrent writes the file then (as the store: written, recorded, told to the controller).
 */
let laterAutosave = false;
function writeOwnerFile() {
  fileOnDisk = clone(local);
  if (fileLoc) {
    fileAt = JSON.stringify(fileOnDisk);
    void wroteFile(fileAt);
    ctrl.noteFile(fileLoc, fileAt);
  }
}
/** F6b: where the owner's file is, and what it holds as this window knows it (null = unknown). */
let fileLoc: string | null = 'local:/projekty/Test/Test.aidraft.json';
let fileAt: string | null = null;
/** store.ts recordWrote: what this device wrote to the file, as a work print (F6b). */
async function wroteFile(content: string) {
  const { workPrint: wp } = await import('../src/cloud/ownersync');
  await putDoc({ key: `wrote:${fileLoc}`, content: wp(normalizeProject(JSON.parse(content))), version: fileLoc! });
}
/** main.ts: !store.readOnly – false while another window of this device edits the project (D-071). */
let mayOpenOwn = true;
let shareBlocked: string | null = null;
let hubShown = false;
/** host.canvasLockChanged calls (D-090 (4)). */
let lockCalls = 0;
const host = {
  editor: { getBlocks: () => editorBlocks.map((b) => ({ ...b })), selectionInfo: () => null },
  paperWrap: fakeEl(),
  // breakBase: the local Beat Board view can't be read – only read() uses it (pushData never does),
  // so the read fails in validation (SyncReadError) while sending still works normally.
  project: () =>
    breakBase
      ? ({
          ...local,
          beatBoard: {
            ...local.beatBoard,
            get view(): never {
              throw new Error('poškozený lokální stav');
            },
          },
        } as Project)
      : local,
  loadShared: (pp: Project, _title: string, same: boolean) => {
    sameLoads.push(same);
    if (failLoad) throw new Error('načtení selhalo');
    onLoad?.(pp); // main.ts loadProject: cloud.noteLoaded before the open project changes
    loadSharedCalls++;
    if (failAfterLoad) throw new Error('vykreslení sdíleného projektu selhalo');
    local = pp;
    editorBlocks = pp.blocks;
  },
  putAway: (text: string) => void putAway.push(text),
  applyRemote: (pp: Project, live?: boolean) => {
    applyRemoteCalls++;
    lastLive = live;
    if (failApply) throw new Error('vykreslení selhalo');
    // main.ts applyRemoteProject: the OPEN project changes in place (state.project), its conflict list
    // a union with the open project's.
    const prev = local;
    if (!prev) {
      local = pp;
    } else {
      const before = clone(prev);
      for (const k of Object.keys(prev) as (keyof Project)[]) if (!(k in pp) && k !== 'share' && k !== 'rev') delete prev[k];
      Object.assign(prev, clone(pp), { share: before.share ?? pp.share, rev: withWriteLevel(before.rev ?? pp.rev, writeLevelOf(pp)) });
      applySharedConflicts(prev, before);
    }
    editorBlocks = clone(local.blocks);
  },
  notCarried: (what: readonly { id: string; field: string }[]) => void notCarried.push(...what.map((x) => `${x.field} ${x.id}`)),
  leftOver: () => void leftOvers++,
  setReadOnly: (ro: boolean) => {
    readOnly = ro;
  },
  stateChanged() {},
  setShare() {},
  openHub() {},
  // main.ts: the content stays open, unsaved (#60).
  keepUnsaved(pp: Project, _title: string, replace: boolean, same: boolean) {
    sameLoads.push(same);
    keptUnsaved.push({ replace, text: JSON.stringify(pp) });
    if (!replace) {
      onLoad?.(pp);
      local = pp;
      editorBlocks = pp.blocks;
    }
  },
  // main.ts: store.locKey / store.currentFile() – the owner's file (F6b).
  locKey: () => fileLoc,
  currentFile: () => (fileLoc && fileAt !== null ? { loc: fileLoc, content: fileAt } : null),
  async saveConflictCopy(pp: Project, _why?: string, uid?: string | null) {
    conflictCopies.push(clone(pp));
    copyAccounts.push(uid);
    await duringConflictCopy?.();
    // main.ts: the copy's record goes into the copied project's list (only if it is still open).
    if (conflictOk && recordCopies && local === pp) addConflicts(pp, [sharedCopyConflict(pp.share?.pid ?? '', 'Kopie (konflikt)', JSON.stringify(pp))]);
    // main.ts: a copy not kept returns why (told by the controller, #33).
    if (!conflictOk && conflictError) return { error: conflictError };
    return conflictOk;
  },
  // main.ts: store.changed() – the file is saved with the open project's content (taken here).
  fileChanged() {
    fileChangedCalls++;
    if (laterAutosave) return;
    fileOnDisk = clone(local);
    // main.ts: the store writes the file, records what it wrote and tells the controller (F6b).
    if (fileLoc) {
      fileAt = JSON.stringify(fileOnDisk);
      void wroteFile(fileAt);
      ctrl.noteFile(fileLoc, fileAt);
    }
  },
  mayOpenOwn: () => mayOpenOwn,
  shareBlocked: () => shareBlocked,
  hubShown: () => hubShown,
  canvasLockChanged: () => void lockCalls++,
  async saveCurrent(still: () => boolean) {
    await duringSave?.();
    if (!still() || !saveOk) return false;
    savedFiles.push(clone(local));
    if (laterAutosave) writeOwnerFile();
    return true;
  },
};
const ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
onLoad = (pp) => ctrl.noteLoaded(pp);
const priv = ctrl as unknown as {
  session: CollabSession | null;
  info: unknown;
  status: string;
  statusMsg: string;
  statusDetail: string;
  loaded: boolean;
  loads: number;
  sessionLoads: number;
  pendingShared: string | null;
  events(): { status(st: 'online' | 'offline' | 'error', m?: string): void };
  renderStatus(): void;
};
const statusEl = () => elById('cloud-status') as { textContent: string; title: string; hidden: boolean };

/**
 * Opens a live session of `proj` in the controller (as a local collaboration room) + a colleague's replica.
 * `loaded`: the open document already shows the session (what openCloud sets after a successful load).
 */
async function open(role: 'editor' | 'viewer', proj: Project, loaded = true) {
  await ctrl.leave();
  local = clone(proj);
  editorBlocks = clone(proj.blocks);
  const s = new CollabSession(new QuietTransport(), role, { uid: 'u1', name: 'Eva', photo: null, color: '#000' }, priv.events() as never);
  priv.session = s;
  priv.sessionLoads = priv.loads; // the session belongs to the open project (as openCloud sets it)
  await s.start(clone(proj));
  priv.loaded = loaded;
  priv.info = { pid: null, title: 'Test', role, link: 'edit', local: true, ownerName: '' };
  priv.renderStatus();
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(s.engine.doc));
  let colProject = col.read(clone(proj));
  /** The colleague changes their copy; the update arrives in our session like from the network. */
  const colleagueEdits = async (edit: (cp: Project) => void) => {
    edit(colProject);
    const before = Y.encodeStateVector(s.engine.doc);
    col.pushBlocks(colProject.blocks);
    col.pushData(colProject);
    Y.applyUpdate(s.engine.doc, Y.encodeStateAsUpdate(col.doc, before), REMOTE_ORIGIN);
    colProject = col.read(colProject);
    await wait(80); // the session reads remote changes on a short timer
  };
  let localWrites = 0;
  s.engine.doc.on('update', (_u: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE_ORIGIN) localWrites++;
  });
  return { s, colleagueEdits, localWrites: () => localWrites };
}
const project = () => {
  const pr = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí.')]);
  pr.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'první', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
  return pr;
};

// 6. Editor: normal changes, read error -> recovery (status "online" only after the changes are shown)
{
  const o = await open('editor', project());
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 1'));
  eq('controller: colleague change shown, status synchronised', [local.notes[0].text, /synchronizováno/.test(statusEl().textContent)], ['od kolegy 1', true]);

  breakBase = true; // the next read fails inside the validation (SyncReadError)
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 2'));
  eq('controller: read error shown, nothing applied', [statusEl().textContent.includes(REMOTE_READ_FAILED), statusEl().title.includes('nepodařilo načíst'), local.notes[0].text], [true, true, 'od kolegy 1']);
  priv.events().status('offline');
  priv.events().status('online');
  eq('controller: read error shown again after reconnect', statusEl().textContent.includes(REMOTE_READ_FAILED), true);

  breakBase = false;
  failApply = true; // 1a: the next read succeeds, but showing it fails -> must not report "synchronised"
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 3'));
  eq('controller: failed showing never reports "synchronised"', [/synchronizováno/.test(statusEl().textContent), statusEl().textContent.includes(REMOTE_APPLY_FAILED)], [false, true]);
  eq('controller: the showing error is thrown on (not swallowed)', uncaught.some((e) => e instanceof Error && e.message === 'vykreslení selhalo'), true);
  failApply = false;
  await ctrl.leave();
}

// 6b (#809). Closed windows of this device wrote something last: the app is told once, when it shows what the others wrote.
{
  const o = await open('editor', project());
  const s = priv.session!;
  const say = () => (ctrl as unknown as { events(m: () => CollabSession | null): { leftOver(): void } }).events(() => s).leftOver();
  leftOvers = 0;
  say();
  eq('controller: what closed windows left is told to the app', leftOvers, 1);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy'));
  eq('controller: … once', leftOvers, 1);
  // (What the others wrote can't be read: later.)
  breakBase = true;
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 2'));
  say();
  eq('controller: … not while their changes can\'t be read', [leftOvers, ctrl.unread], [1, true]);
  breakBase = false;
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 3'));
  eq('controller: … but once they are shown', [leftOvers, ctrl.unread], [2, false]);
  await ctrl.leave();
  say();
  eq('controller: … never of a project left', leftOvers, 2);
}

// 6a (#624). A plot line set here on a line a colleague deleted meanwhile: said, and in the list.
{
  const o = await open('editor', project());
  editorBlocks.find((b) => b.id === 'a1')!.color = 'a';
  await o.colleagueEdits((cp) => (cp.blocks = cp.blocks.filter((b) => b.id !== 'a1')));
  const rec = local.mergeConflicts?.find((c) => c.state === 'open');
  eq('controller: a plot line of a line deleted meanwhile is said and told', [notCarried, rec?.place?.field, rec?.other], [['color a1'], 'color', 'a']);
  eq('controller: … in words', [notCarriedNotice([{ id: 'a', field: 'color' }]), notCarriedNotice([{ id: 'a', field: 'dual' }, { id: 'b', field: 'dual' }])], [
    'Změnili jste barvu u 1 řádku, který ale kolega mezitím spojil s jiným řádkem nebo smazal – změna se nepřenesla, najdete ji v seznamu konfliktů.',
    'Změnili jste dvojitý dialog u 2 řádků, které ale kolega mezitím spojil s jinými řádky nebo smazal – změna se nepřenesla, najdete ji v seznamu konfliktů.',
  ]);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy'));
  eq('controller: … once', notCarried.length, 1);
  await ctrl.leave();
}

// 6b (#248, D-140). A colleague's change in a session that shows the open project: live (the script's
// history stays); while the session is still being opened (nothing sent yet): not live (cleared).
{
  const o = await open('editor', project());
  lastLive = undefined;
  await o.colleagueEdits((cp) => (cp.blocks[1].text = 'Petr sedí u okna.'));
  eq('#248 a colleague\'s change in the open session: live', [lastLive, editorBlocks[1].text], [true, 'Petr sedí u okna.']);
  const o2 = await open('editor', project(), false);
  lastLive = undefined;
  await o2.colleagueEdits((cp) => (cp.blocks[1].text = 'Petr stojí.'));
  eq('#248 … while the session is still being opened: not live', [lastLive, editorBlocks[1].text], [false, 'Petr stojí.']);
  await ctrl.leave();
}

// 6b. A colleague switches a paragraph to an alternate at once (#619): where one's own words are is said, once.
for (const switched of [false, true]) {
  const pr = project();
  pr.alts = [{ id: 'v1', b: 'a1', type: 'action', text: 'Jana sedí.', at: 1, o: 0 }, { id: 'v2', b: 'a1', type: 'action', text: 'Jana stojí.', at: 1, o: 1 }];
  const o = await open('editor', pr);
  const col = new SyncEngine();
  col.doc.clientID = 2 ** 32 - 1; // (of two switches at once the higher client's one is shown)
  watchOverwrites(col, [REMOTE_ORIGIN]);
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(o.s.engine.doc), REMOTE_ORIGIN);
  const cp = col.read(clone(pr));
  const swap = (p: Project, blocks: Project['blocks'], id: string, as: string) => {
    const a = p.alts!.find((x) => x.id === id)!;
    p.alts = [...p.alts!.filter((x) => x !== a), { id: as, b: 'a1', type: 'action', text: blocks[1].text, at: 2, o: a.o }];
    blocks[1].text = a.text;
  };
  if (switched) swap(local, editorBlocks, 'v2', 'mine');
  else editorBlocks[1].text = 'Petr sedí a čeká.';
  ctrl.localEdit();
  ctrl.changed();
  await wait(200);
  swap(cp, cp.blocks, 'v1', 'theirs');
  col.pushBlocks(cp.blocks, undefined, () => cp.alts);
  col.pushData(cp);
  putAway.length = 0;
  Y.applyUpdate(o.s.engine.doc, Y.encodeStateAsUpdate(col.doc, Y.encodeStateVector(o.s.engine.doc)), REMOTE_ORIGIN);
  await wait(80);
  eq(`#619 ${switched ? 'both switched' : 'written into, the colleague switched'}: the script, the alternates, what is said`, [editorBlocks[1].text, local.alts?.map((a) => a.text).sort(), putAway], [
    'Jana sedí.',
    switched ? ['Jana stojí.', 'Petr sedí.'] : ['Jana stojí.', 'Petr sedí a čeká.'],
    [putAwayMsg(switched ? 'switch' : 'text', ['Jana sedí.'])],
  ]);
  await o.colleagueEdits((c) => (c.notes[0].text = 'něco dalšího'));
  eq('#619 … once', putAway.length, 1);
}
eq('#619 where it is, by the paragraph', [putAwayMsg('switch', ['Jana sedí.']), putAwayMsg('gone', ['a', 'b'])], [
  'Odstavec „Jana sedí.“ se ve stejnou chvíli změnil i jinde. Ve scénáři je tamní verze, vaše je mezi jeho alternativami.',
  'Víc odstavců (2) už ve scénáři není – jinde byly mezitím spojeny s vedlejšími, odloženy nebo smazány. Verze, na které jste přepnuli, jsou mezi alternativami.',
]);

// 7. Editor: after showing failed, no path sends the old local state into the shared document
{
  uncaught.length = 0;
  const o = await open('editor', project());
  failApply = true;
  // The colleague changes the script text and a note; showing it fails -> our open document stays old.
  await o.colleagueEdits((cp) => {
    cp.blocks[1].text = 'Petr sedí a čeká na Janu.';
    cp.notes[0].text = 'změna kolegy';
  });
  failApply = false;
  eq('safe mode: read-only, status explains it, error thrown on', [readOnly, statusEl().textContent.includes(REMOTE_APPLY_FAILED), uncaught.length > 0], [true, true, true]);
  eq('safe mode: our open document still has the old state', [editorBlocks[1].text, local.notes[0].text], ['Petr sedí.', 'první']);
  // A later colleague change arrives too (it must not be "answered" with our old state).
  await o.colleagueEdits((cp) => cp.notes.push({ ...cp.notes[0], id: 'n2', text: 'další od kolegy' }));
  const before = dump(o.s.engine.doc);
  const writesBefore = o.localWrites();
  ctrl.localEdit();
  ctrl.changed();
  await wait(250); // the changed() timer would fire after 150 ms
  priv.events().status('offline');
  priv.events().status('online'); // reconnect
  eq('safe mode survives a reconnect', [statusEl().textContent.includes(REMOTE_APPLY_FAILED), readOnly], [true, true]);
  ctrl.localEdit();
  eq('safe mode: no write by localEdit / changed / remote / reconnect', [o.localWrites() - writesBefore, dump(o.s.engine.doc) === before], [0, true]);
  const doc = o.s.engine.doc;
  eq("the colleague's changes are intact in the shared document", [
    JSON.parse(String(doc.getMap('notes').get('n1'))).text,
    (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
  ], ['změna kolegy', 'Petr sedí a čeká na Janu.']);
  const writesBeforeLeave = o.localWrites();
  await ctrl.leave();
  eq('safe mode: leave() sends nothing either', o.localWrites() - writesBeforeLeave, 0);
  eq('leave() clears the flags and the status', [priv.status, priv.statusMsg, priv.statusDetail, readOnly, statusEl().hidden, (ctrl as unknown as { remoteApplyFailed: boolean }).remoteApplyFailed, (ctrl as unknown as { remoteReadError: unknown }).remoteReadError], [
    'online',
    '',
    '',
    false,
    true,
    false,
    null,
  ]);
}

// 8. After leaving, a new project opens and works normally (changes shown, local edits sent)
{
  const pr = project();
  pr.blocks[1] = B('a1', 'action', 'Nový projekt.');
  const o = await open('editor', pr);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'nový projekt – kolega'));
  eq('new session: colleague change shown, status synchronised', [local.notes[0].text, /synchronizováno/.test(statusEl().textContent), readOnly], ['nový projekt – kolega', true, false]);
  const w = o.localWrites();
  editorBlocks = editorBlocks.map((b) => (b.id === 'a1' ? { ...b, text: 'Nový projekt, upraveno.' } : b));
  ctrl.localEdit();
  eq('new session: local edits are sent again', [o.localWrites() > w, (o.s.engine.doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString()], [true, 'Nový projekt, upraveno.']);
  await ctrl.leave();
}

// 9. Viewer: changes shown, read error shown, failed showing -> read-only stays, nothing written
{
  uncaught.length = 0;
  const o = await open('viewer', project());
  readOnly = true; // the app opens a viewer read-only
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře'));
  eq('viewer: colleague change shown', [local.notes[0].text, /jen pro čtení · synchronizováno/.test(statusEl().textContent)], ['pro čtenáře', true]);
  breakBase = true;
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře 2'));
  breakBase = false;
  eq('viewer: read error shown', statusEl().textContent.includes(REMOTE_READ_FAILED), true);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře 3'));
  eq('viewer: next read succeeds, status synchronised', [local.notes[0].text, /synchronizováno/.test(statusEl().textContent)], ['pro čtenáře 3', true]);
  failApply = true;
  const w = o.localWrites();
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře 4'));
  failApply = false;
  ctrl.localEdit();
  ctrl.changed();
  await wait(200);
  eq('viewer: failed showing -> read-only, error shown and thrown, nothing written', [readOnly, statusEl().textContent.includes(REMOTE_APPLY_FAILED), uncaught.length > 0, o.localWrites() - w], [true, true, true, 0]);
  await ctrl.leave();
}

// F. A session whose content isn't shown yet: incoming changes are read and shown, nothing is sent
{
  const o = await open('editor', project(), false);
  const w = o.localWrites();
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'během otevírání'));
  eq('F: before loading, a colleague change is still read and shown', local.notes[0].text, 'během otevírání');
  const before = dump(o.s.engine.doc);
  // The open document holds something else (as if another project were still open).
  editorBlocks = [B('zz', 'action', 'Cizí obsah.')];
  local = { ...local, notes: [] };
  ctrl.localEdit();
  ctrl.changed();
  await wait(250);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'během otevírání 2'));
  const afterEdits = dump(o.s.engine.doc);
  const w2 = o.localWrites();
  await ctrl.leave();
  eq('F: before loading, localEdit / changed / remote send nothing', [w2 - w, afterEdits.includes('Cizí obsah'), afterEdits.includes('během otevírání 2')], [0, false, true]);
  eq('F: …and leave() sends nothing either', [o.localWrites() - w2, before.includes('během otevírání')], [0, true]);
}

// K. Beat Board canvas in a live session: colleague's moves shown, safe mode writes no positions
const canvasProject = () => {
  const pr = project();
  for (let i = 0; i < 60; i++) pr.beatBoard.beats.push({ id: `k${i}`, title: `K${i}`, text: '', color: '', laneId: 'lane1', start: i, length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k0: { x: 1, y: 1 } }, type: { k0: 'turn' } };
  return pr;
};
{
  const o = await open('editor', canvasProject());
  await o.colleagueEdits((cp) => {
    cp.beatBoard.canvas.pos!.k1 = { x: 200, y: 50 };
    cp.beatBoard.canvas.type!.k1 = 'note';
  });
  eq('K: colleague moves / types a card -> shown locally, status synchronised', [local.beatBoard.canvas.pos!.k1, local.beatBoard.canvas.type!.k1, /synchronizováno/.test(statusEl().textContent)], [{ x: 200, y: 50 }, 'note', true]);
  const w = o.localWrites();
  for (let i = 10; i < 60; i++) local.beatBoard.canvas.pos![`k${i}`] = { x: i, y: i };
  ctrl.changed();
  await wait(250);
  eq('K: moving 50 cards locally = 1 write with all 50 positions', [o.localWrites() - w, o.s.engine.doc.getMap('bpos').size], [1, 52]);
  failApply = true;
  uncaught.length = 0;
  await o.colleagueEdits((cp) => (cp.beatBoard.canvas.pos!.k2 = { x: 9, y: 9 }));
  failApply = false;
  const before = dump(o.s.engine.doc);
  const w2 = o.localWrites();
  local.beatBoard.canvas.pos!.k3 = { x: 333, y: 333 };
  ctrl.changed();
  await wait(250);
  eq('K: safe mode – a local move writes nothing, the colleague’s move stays', [o.localWrites() - w2, dump(o.s.engine.doc) === before, JSON.parse(String(o.s.engine.doc.getMap('bpos').get('k2')))], [0, true, { x: 9, y: 9 }]);
  await ctrl.leave();
}

// D. Images (D-084): a split item whose image the shared document lacks is shown from the local project
// and the controller writes it back on its own (no local edit needed); a viewer never writes it.
{
  const img = 'data:image/png;base64,' + 'iVBORw0KGgo'.repeat(500);
  const h = imageAddress(img);
  const pr = project();
  pr.bible.entities = [{ id: 'e1', kind: 'character', name: 'E1', description: '', category: '', aliases: [], images: [img], updatedAt: 1 } as Project['bible']['entities'][number]];
  const P = normalizeProject(clone(pr));
  let editorMs = 0;
  for (const role of ['editor', 'viewer'] as const) {
    const o = await open(role, P);
    // A phase-2 colleague split e1; the image document itself never arrived (lost / damaged).
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(o.s.engine.doc));
    const sv = Y.encodeStateVector(remote);
    remote.transact(() => {
      const v = JSON.parse(remote.getMap<string>('bible').get('e1')!);
      delete v.images;
      remote.getMap('bible').set('e1', JSON.stringify(v));
      remote.getMap('bimg').set('e1', JSON.stringify([h]));
      remote.getMap('img').delete(h); // phase 2 seeded it – lost here
    });
    Y.applyUpdate(o.s.engine.doc, Y.encodeStateAsUpdate(remote, sv), REMOTE_ORIGIN);
    const t0 = Date.now();
    await wait(400);
    // The editor writes it back on the session's own timer: on a busy machine that may come later than
    // 400 ms, so its write is awaited (up to 10 s) instead of assumed (#363). The viewer (checked second) is
    // given at least twice the time the editor's write took, so a viewer's wrong write, as late as the
    // editor's right one, is still seen.
    if (role === 'editor') {
      for (let k = 0; k < 100 && o.s.engine.doc.getMap('img').get(h) !== img; k++) await wait(100);
      editorMs = Date.now() - t0;
    } else await wait(Math.max(0, 2 * editorMs - (Date.now() - t0)));
    eq(`controller ${role}: the image still shown`, local.bible.entities.find((e) => e.id === 'e1')?.images.map(imageAddress), [h]);
    eq(`controller ${role}: ${role === 'editor' ? 'written back without a local edit' : 'never written'}`, o.s.engine.doc.getMap('img').get(h) === img, role === 'editor');
    await ctrl.leave();
  }
}

// ==================================================================== opening a shared project (openCloud)
const { db, deleteDocs, getDoc, putDoc } = await import('../src/local/db');
const { connectivity } = await import('../src/local/connectivity');
const { FirestoreTransport, OpenCancelledError } = await import('../src/cloud/firestore');
const alerts: string[] = [];
(globalThis as unknown as { alert: (m: unknown) => void }).alert = (m) => alerts.push(String(m));
(ctrl as unknown as { user: unknown }).user = { uid: 'u1', name: 'Eva', email: '', photo: null };

// The server, test-only: the transport delivers `server[pid]` when it connects and records what it sends.
const server = new Map<string, Uint8Array>();
const sent = new Map<string, number>();
const FT = FirestoreTransport.prototype as unknown as Record<string, unknown>;
/** A gate per pid: FT.start waits for it (an opening paused while connecting). */
const ftGate = new Map<string, Promise<void>>();
/** The role the server reports for a pid when the transport connects (none = not reported). */
const ftRole = new Map<string, 'owner' | 'editor' | 'viewer'>();
const ftStarts = new Map<string, number>();
const ftStops = new Map<string, number>();
/** The handlers of each pid's connection (#559: the test reports a change of the access through them). */
const ftH = new Map<string, TransportHandlers>();
/** Pids whose writes the server refuses (permission-denied). */
const ftDeny = new Set<string>();
FT.start = async function (this: { pid: string }, h: TransportHandlers) {
  ftStarts.set(this.pid, (ftStarts.get(this.pid) ?? 0) + 1);
  ftH.set(this.pid, h);
  await ftGate.get(this.pid);
  const r = ftRole.get(this.pid);
  if (r) h.role?.(r);
  const st = server.get(this.pid);
  if (st) h.update(st);
  h.status('online');
};
FT.presence = () => {};
FT.stop = async function (this: { pid: string }) {
  ftStops.set(this.pid, (ftStops.get(this.pid) ?? 0) + 1);
};
FT.sendBatch = async function (this: { pid: string }, items: unknown[]) {
  if (ftDeny.has(this.pid)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  sent.set(this.pid, (sent.get(this.pid) ?? 0) + items.length);
};

const sharedProject = () => {
  const pr = newProject([B('x1', 'scene', 'EXT. NÁDRAŽÍ - NOC'), B('x2', 'action', 'Jana čeká na vlak.')]);
  pr.meta.title = 'Sdílený film';
  pr.notes.push({ id: 'k1', blockId: 'x2', start: 0, end: 4, quote: 'Jana', tag: 'tfix', text: 'poznámka kolegy', author: 'Jan', created: '', draft: '', resolved: false, replies: [] });
  return pr;
};
/** Another project of the user's – what is open in the app when a shared project is being opened. */
const showOtherProject = () => {
  local = newProject([B('m1', 'scene', 'INT. BYT - DEN'), B('m2', 'action', 'Úplně jiný projekt.')]);
  local.meta.title = 'Můj jiný projekt';
  local.notes.push({ id: 'm', blockId: 'm2', start: 0, end: 5, quote: 'Úplně', tag: 'tfix', text: 'moje poznámka', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
  editorBlocks = clone(local.blocks);
};
const seeded = (pr: Project) => {
  const e = new SyncEngine();
  e.seed(pr);
  return e;
};
async function cacheShare(pid: string, role: 'owner' | 'editor' | 'viewer') {
  const info = { id: pid, title: 'Sdílený film', owner: role === 'owner' ? 'u1' : 'u2', ownerName: 'Jan', link: 'edit', updatedAt: 0 };
  await putDoc({ key: `share:u1:${pid}`, info: { info, role } });
}
/** The shared document as stored on this device (y:<pid>) – its real content. */
async function stored(pid: string) {
  const row = await getDoc(`y:u1:${pid}`);
  if (!row?.state) return null;
  const d = new Y.Doc();
  Y.applyUpdate(d, row.state as Uint8Array);
  const out = dump(d);
  d.destroy();
  return out;
}
/** Updates waiting in the outbox (sync_queue) for the shared project. */
const outbox = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs').length;
const leftSafely = () => [priv.session === null, priv.loaded, priv.status, priv.statusMsg, readOnly];
const LEFT = [true, false, 'online', '', false];
/** Counts every attempt to write into a session (even ones the session would ignore). */
let pushCalls = 0;
const { pushBlocks: origPushBlocks, pushData: origPushData } = CollabSession.prototype;
CollabSession.prototype.pushBlocks = function (this: CollabSession, b: Block[]) {
  pushCalls++;
  return origPushBlocks.call(this, b);
};
CollabSession.prototype.pushData = function (this: CollabSession, pr: Project, keep?: ReadonlySet<'bpos' | 'btype'>, hold?: (k: string) => boolean) {
  pushCalls++;
  return origPushData.call(this, pr, keep, hold);
};

connectivity.report(false); // A–D: offline, opened from the local copy

// A. Editor: showing the shared project fails -> nothing of the other project gets into it
{
  const pid = 'pA';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  const before = await stored(pid);
  failLoad = true;
  alerts.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid);
  failLoad = false;
  const after = await stored(pid);
  eq('A: load fails – the stored shared document is unchanged', [after === before, before === dump(S.doc), after?.includes('Úplně jiný projekt'), after?.includes('moje poznámka')], [true, true, false, false]);
  eq('A: no write attempted, nothing queued in sync_queue', [pushCalls, await outbox(pid)], [0, 0]);
  eq('A: session left safely, the load error shown', [...leftSafely(), alerts.some((a) => a.includes('nepodařilo otevřít') && a.includes('načtení selhalo'))], [...LEFT, true]);
  eq('A: the other project stays open untouched', [local.meta.title, editorBlocks.map((b) => b.text)], ['Můj jiný projekt', ['INT. BYT - DEN', 'Úplně jiný projekt.']]);
}

// E. After the failure the same project opens normally and local edits are sent again
{
  const pid = 'pA';
  showOtherProject();
  // The workspace chosen before the session started is the one its presence says (#85, D-087).
  ctrl.setView('bible');
  await ctrl.openCloud(pid);
  eq('E: the new session knows the workspace on screen', (priv.session as unknown as { view: string }).view, 'bible');
  ctrl.setView('editor');
  eq('E: reopened – the shared project is shown', [priv.session !== null, priv.loaded, local.meta.title, editorBlocks.map((b) => b.text)], [true, true, 'Sdílený film', ['EXT. NÁDRAŽÍ - NOC', 'Jana čeká na vlak.']]);
  const queuedBefore = await outbox(pid);
  editorBlocks = editorBlocks.map((b) => (b.id === 'x2' ? { ...b, text: 'Jana čeká na vlak, který nepřijede.' } : b));
  ctrl.localEdit();
  await wait(100);
  const doc = priv.session!.engine.doc;
  eq('E: the edit is in the shared document and queued in sync_queue', [(doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(), (await outbox(pid)) > queuedBefore], ['Jana čeká na vlak, který nepřijede.', true]);
  await ctrl.leave();
  eq('E: leave() kept it in the stored copy and reset the state', [(await stored(pid))?.includes('který nepřijede'), ...leftSafely()], [true, ...LEFT]);
}

// E2 (#624). A colleague's deletion that comes right before the project is closed: said then; one found while a
// project is being opened: said once it is shown.
{
  const pid = 'pE2';
  const S = seeded(sharedProject());
  watchOverwrites(S, [REMOTE_ORIGIN], { put: () => undefined, del: () => undefined }); // (a deletion says what it knew)
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  await ctrl.openCloud(pid);
  editorBlocks = editorBlocks.map((b) => (b.id === 'x2' ? { ...b, color: 'a' } : b));
  ctrl.localEdit();
  const cut = S.read(sharedProject());
  S.pushBlocks(cut.blocks.filter((b) => b.id !== 'x2'));
  notCarried.length = 0;
  Y.applyUpdate(priv.session!.engine.doc, Y.encodeStateAsUpdate(S.doc), REMOTE_ORIGIN);
  await ctrl.leave();
  eq('E2: a plot line of a line deleted right before closing is said', notCarried, ['color x2']);
  notCarried.length = 0;
  const proto = CollabSession.prototype;
  const orig = proto.notCarried;
  const found = [{ id: 'x2', field: 'dual' as const }];
  proto.notCarried = () => found.splice(0);
  await ctrl.openCloud(pid);
  proto.notCarried = orig;
  eq('E2: one found by the opening is said once it is shown', [notCarried, priv.loaded], [['dual x2'], true]);
  await ctrl.leave();
}

// K2. Canvas offline: opening writes nothing; moving 50 cards = exactly 1 queued update with those positions
{
  const pid = 'pK';
  const pr = sharedProject();
  for (let i = 0; i < 60; i++) pr.beatBoard.beats.push({ id: `k${i}`, title: `K${i}`, text: '', color: '', laneId: 'lane1', start: i, length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k0: { x: 1, y: 1 } }, type: {} };
  const S = seeded(pr);
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  await ctrl.openCloud(pid);
  const q0 = await outbox(pid);
  const doc = priv.session!.engine.doc;
  const stateBefore = Y.encodeStateAsUpdate(doc);
  ctrl.changed(); // as after opening the Beat Board / the canvas: nothing changed by the user
  await wait(250);
  eq('K2: opening the shared project and the canvas queues nothing', [await outbox(pid), local.beatBoard.canvas.pos], [q0, { k0: { x: 1, y: 1 } }]);
  for (let i = 10; i < 60; i++) local.beatBoard.canvas.pos![`k${i}`] = { x: i * 2, y: -i };
  ctrl.changed();
  await wait(250);
  const items = (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs');
  const copy = new Y.Doc();
  Y.applyUpdate(copy, stateBefore);
  const d0 = JSON.parse(dump(copy)) as Record<string, unknown>;
  Y.applyUpdate(copy, items[items.length - 1].payload as Uint8Array);
  const d1 = JSON.parse(dump(copy)) as Record<string, unknown>;
  const changedKeys = Object.keys(d1).filter((k) => JSON.stringify(d1[k]) !== JSON.stringify(d0[k]));
  eq('K2: exactly 1 queued update; applied to the previous state it changes exactly the 50 positions', [
    items.length - q0,
    changedKeys.length,
    changedKeys.every((k) => k.startsWith('bpos/')),
    d1['bpos/k42'],
  ], [1, 50, true, '{"x":84,"y":-42}']);
  await ctrl.leave();
}

// F6b (D-066): a replay of the owner's file needs this device's prints – the shared copy on the device
// as last synchronised, and the file as this device wrote it (tests from before F6b set them).
const { workPrint } = await import('../src/cloud/ownersync');
async function trust(pid: string) {
  const row = await getDoc(`y:u1:${pid}`);
  const e = new SyncEngine();
  if (row?.state) Y.applyUpdate(e.doc, row.state);
  await putDoc({ key: `synced:${pid}`, content: workPrint(e.read(newProject())), version: fileLoc! });
  await putDoc({ key: `wrote:${fileLoc}`, content: workPrint(local), version: fileLoc! });
}

// K3. Owner replays a newer file saved by an OLD app version (no canvas): positions in the document survive
{
  const pid = 'pK3';
  const pr = sharedProject();
  pr.beatBoard.beats.push({ id: 'k', title: 'K', text: '', color: '', laneId: 'lane1', start: 2, length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k: { x: 120, y: -40 } }, type: { k: 'turn' } };
  const S = seeded(pr);
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'owner');
  const f = clone(pr);
  delete (f.beatBoard as { canvas?: unknown }).canvas; // what an old version writes
  f.blocks[1].text = 'Ze souboru staré verze.';
  f.share = { pid, owner: 'u1' };
  f.rev = { updatedAt: Date.now() + 60_000, version: 2 };
  local = normalizeProject(f);
  editorBlocks = clone(local.blocks);
  const posBefore = JSON.stringify([...S.doc.getMap<string>('bpos').entries(), ...S.doc.getMap<string>('btype').entries()]);
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(100);
  const doc = priv.session!.engine.doc;
  eq('K3: the old file is replayed (text) but positions / types in the document stay', [
    (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
    JSON.stringify([...doc.getMap<string>('bpos').entries(), ...doc.getMap<string>('btype').entries()]) === posBefore,
  ], ['Ze souboru staré verze.', true]);
  eq('K3: the shown project has the positions again', [local.beatBoard.canvas.pos, local.beatBoard.canvas.type], [{ k: { x: 120, y: -40 } }, { k: 'turn' }]);
  await ctrl.leave();
}

// K4–K9. Chyba 3 (D-060 (1), variant a+): the owner's file was last saved by an OLD version (no canvas),
// the owner moves / retypes ONE card offline (the section becomes known but incomplete), then the
// shared project is opened -> the colleagues' positions / types must survive – also after a restart.
const { canvasMarkKey } = await import('../src/cloud/session');
const markRows = async (pid: string) => [!!(await getDoc(canvasMarkKey(pid, 'bpos'))), !!(await getDoc(canvasMarkKey(pid, 'btype'))), !!(await getDoc(canvasMarkKey(pid, 'bedge'))), !!(await getDoc(canvasMarkKey(pid, 'bscn'))), !!(await getDoc(canvasMarkKey(pid, 'bchr'))), !!(await getDoc(canvasMarkKey(pid, 'bseq'))), !!(await getDoc(canvasMarkKey(pid, 'btag')))];
const memMarks = (c: Ctrl, pid: string) => [...((c as unknown as { canvasUnknown: Map<string, Set<string>> }).canvasUnknown.get(pid) ?? [])].sort();
/** A shared project with three cards placed and typed by the team. */
const teamCanvas = () => {
  const pr = sharedProject();
  for (const k of ['k1', 'k2', 'k3']) pr.beatBoard.beats.push({ id: k, title: k.toUpperCase(), text: '', color: '', laneId: 'lane1', start: Number(k[1]), length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k1: { x: 100, y: 10 }, k2: { x: 400, y: 20 }, k3: { x: 700, y: 30 } }, type: { k2: 'note', k3: 'turn' }, links: { e1: { f: 'k2', t: 'k3' }, e2: { f: 'k1', k: 'setup' } }, scenes: { k2: ['sA', 'sB'] }, chrono: { k1: { o: 'G' }, k3: { o: 'V', l: 'Noc' } }, seq: {}, tags: { k2: { e: ['x'], v: '+' } } };
  return pr;
};
async function seedCanvas(pid: string, pr = teamCanvas()) {
  const S = seeded(pr);
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'owner');
  return S;
}
/** The owner's file as an old app version saved it: no canvas, newer than the local shared copy. */
const oldFile = (pid: string, pr = teamCanvas()): Project => {
  const f = clone(pr);
  delete (f.beatBoard as { canvas?: unknown }).canvas;
  f.share = { pid, owner: 'u1' };
  f.rev = { updatedAt: Date.now() + 60_000, version: 2 };
  return f;
};
/** The owner's offline edits with the real canvas functions: k1 moved and typed "note". */
const editOffline = (p: Project) => {
  moveCards(p.beatBoard, layout(p.beatBoard), ['k1'], 50, 0);
  setCardTypes(p.beatBoard, ['k1'], 'note');
  p.rev = { updatedAt: Date.now() + 120_000, version: (p.rev?.version ?? 0) + 1 };
};
const canvasOf = (d: Y.Doc) => ({
  bpos: Object.fromEntries([...d.getMap<string>('bpos').entries()].sort()),
  btype: Object.fromEntries([...d.getMap<string>('btype').entries()].sort()),
  bedge: Object.fromEntries([...d.getMap<string>('bedge').entries()].sort()),
  bscn: Object.fromEntries([...d.getMap<string>('bscn').entries()].sort()),
  bchr: Object.fromEntries([...d.getMap<string>('bchr').entries()].sort()),
  btag: Object.fromEntries([...d.getMap<string>('btag').entries()].sort()),
});
const k1Moved = () => {
  const p = normalizeProject(oldFile('x'));
  editOffline(p);
  return JSON.stringify(p.beatBoard.canvas.pos!.k1);
};
const EXPECT = () => ({
  bpos: { k1: k1Moved(), k2: '{"x":400,"y":20}', k3: '{"x":700,"y":30}' },
  btype: { k1: '{"t":"note"}', k2: '{"t":"note"}', k3: '{"t":"turn"}' },
  bedge: { e1: '{"f":"k2","t":"k3"}', e2: '{"f":"k1","k":"setup"}' },
  bscn: { k2: '{"s":["sA","sB"]}' } as Record<string, string>,
  bchr: { k1: '{"o":"G"}', k3: '{"l":"Noc","o":"V"}' } as Record<string, string>,
  btag: { k2: '{"e":["x"],"v":"+"}' } as Record<string, string>,
});

// K4. One app run: load (mark), edit offline, open the shared project
{
  const pid = 'pK4';
  const S = await seedCanvas(pid);
  const docBefore = JSON.parse(dump(S.doc)) as Record<string, unknown>;
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  savedFiles.length = 0;
  saveOk = true;
  ctrl.noteLoaded(local);
  await wait(30);
  const marked = await markRows(pid);
  editOffline(local);
  eq('K4: precondition – the offline edit made the section known with only k1', [Object.keys(local.beatBoard.canvas.pos!), Object.keys(local.beatBoard.canvas.type!)], [['k1'], ['k1']]);
  eq('K4: loading the old file stored the marks (IndexedDB + memory)', [marked, memMarks(ctrl, pid)], [[true, true, true, true, true, true, true], ['bchr', 'bedge', 'bpos', 'bscn', 'bseq', 'btag', 'btype']]);
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  const doc = priv.session!.engine.doc;
  eq('K4: shared document keeps k2 / k3 and has the owner’s k1 change', canvasOf(doc), EXPECT());
  const after = JSON.parse(dump(doc)) as Record<string, unknown>;
  const changed = Object.keys({ ...docBefore, ...after }).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(docBefore[k])).sort();
  eq('K4: compared with before, exactly bpos/k1 and btype/k1 changed (nothing deleted)', changed, ['bpos/k1', 'btype/k1']);
  const st = await stored(pid);
  eq('K4: the copy stored on the device (y:pid) has all parts too', [st?.includes('"bpos/k2"'), st?.includes('"bpos/k3"'), st?.includes('"btype/k3"'), st?.includes('"bscn/k2"')], [true, true, true, true]);
  eq('K4: the open project shows the complete canvas', [Object.keys(local.beatBoard.canvas.pos!).sort(), Object.entries(local.beatBoard.canvas.type!).sort()], [['k1', 'k2', 'k3'], [['k1', 'note'], ['k2', 'note'], ['k3', 'turn']]]);
  eq('K4: the file was saved once with the complete canvas, then the marks were dropped', [savedFiles.length, Object.keys(savedFiles[0]?.beatBoard.canvas.pos ?? {}).sort(), await markRows(pid), memMarks(ctrl, pid)], [1, ['k1', 'k2', 'k3'], [false, false, false, false, false, false, false], []]);
  // K7. No endless writes: nothing changed -> nothing written, nothing queued
  const q = await outbox(pid);
  const d0 = dump(doc);
  ctrl.changed();
  await wait(250);
  ctrl.changed();
  await wait(250);
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(doc));
  let colWrites = 0;
  col.doc.on('update', () => colWrites++);
  col.pushData(col.read(clone(local)));
  eq('K7: afterwards no further writes (document, outbox, a colleague replica)', [dump(doc) === d0, await outbox(pid), colWrites], [true, q, 0]);
  await ctrl.leave();

  // K5b. The protection does not stay forever: with the complete file, an offline "back to Scéna" is sent
  setCardTypes(local.beatBoard, ['k2'], 'scene');
  local.rev = { updatedAt: Date.now() + 600_000, version: 9 };
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  eq('K5b: marks gone -> the owner’s own type removal reaches the document', [priv.session!.engine.doc.getMap('btype').has('k2'), priv.session!.engine.doc.getMap('bpos').size], [false, 3]);
  await ctrl.leave();
}

// #118. The safe mode (D-031) entered while the file is about to be saved with the complete canvas:
// nothing saved (the shown state may be partly applied), the marks stay.
{
  const pid = 'pK118';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  savedFiles.length = 0;
  saveOk = true;
  ctrl.noteLoaded(local);
  await wait(30);
  editOffline(local);
  await trust(pid);
  duringSave = () => {
    duringSave = null;
    (ctrl as unknown as { remoteApplyFailed: boolean }).remoteApplyFailed = true; // as applyRemote failing now
  };
  await ctrl.openCloud(pid, true);
  await wait(150);
  duringSave = null;
  eq('#118: safe mode before the canvas save -> file not saved, marks kept', [savedFiles.length, await markRows(pid), memMarks(ctrl, pid)], [0, [true, true, true, true, true, true, true], ['bchr', 'bedge', 'bpos', 'bscn', 'bseq', 'btag', 'btype']]);
  await ctrl.leave();
  (ctrl as unknown as { canvasUnknown: Map<string, unknown> }).canvasUnknown.delete(pid);
  await deleteDocs(canvasMarkKey(pid, 'bpos'), canvasMarkKey(pid, 'btype'));
}

// #116 (variant A, D-031 unchanged): the safe mode entered while a save of the owner's file is already
// planned. The planned save still writes the file with the state shown (here partly applied: the note
// shown, the script not), but it is never remembered as synchronised – the next opening keeps it as a
// conflict copy (or shows the shared state), never replays it over the colleague's work.
{
  const pid = 'p116';
  const { decideOwner, workPrint: wp, readPrint } = await import('../src/cloud/ownersync');
  const proj = project();
  proj.share = { pid, owner: 'u1' };
  const o = await open('editor', proj);
  priv.info = { pid, title: 'Test', role: 'owner', link: 'edit', local: false, ownerName: '' };
  local.share = { pid, owner: 'u1' };
  await deleteDocs(`synced:${pid}`, `wrote:${fileLoc}`);
  const print0 = wp(o.s.peek(local));
  await putDoc({ key: `synced:${pid}`, content: print0, version: fileLoc! });
  laterAutosave = true;
  fileChangedCalls = 0;
  fileOnDisk = null;
  // A colleague's change shown -> the file save is planned (the autosave comes later).
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy'));
  const planned = fileChangedCalls;
  // The next one is shown only in part (the note), then showing fails -> safe mode.
  const apply = host.applyRemote;
  host.applyRemote = (pp: Project) => {
    local.notes = clone(pp.notes);
    throw new Error('vykreslení selhalo napůl');
  };
  uncaught.length = 0;
  await o.colleagueEdits((cp) => {
    cp.notes[0].text = 'druhá změna kolegy';
    cp.blocks[1].text = 'Petr sedí a čeká.';
  });
  host.applyRemote = apply;
  // The planned autosave runs now (store.pending – also on a project switch or closing the window).
  writeOwnerFile();
  await ctrl.synced();
  await wait(30);
  const file = fileOnDisk as Project | null;
  const synced = readPrint(await getDoc(`synced:${pid}`));
  const wrote = readPrint(await getDoc(`wrote:${fileLoc}`));
  const shared = wp(o.s.engine.read(clone(local)));
  const decision = decideOwner({ file: wp(file!), fileOwn: wp(file!), shared, loc: fileLoc, synced, wrote });
  eq('#116 A: safe mode with a planned save -> the file is written with the partly shown state', [planned > 0, readOnly, file?.notes[0].text, file?.blocks[1].text], [true, true, 'druhá změna kolegy', 'Petr sedí.']);
  eq('#116 A: … never remembered as synchronised (print unchanged)', synced?.print === print0, true);
  eq('#116 A: … the next opening keeps it as a copy, never replays it', decision, 'copy');
  laterAutosave = false;
  await ctrl.leave();
}

// #140: a newer app writes the shared project (`f/rw` above this app's level) – read-only: colleagues'
// changes shown, nothing sent (edits, data, leaving), the owner's file not saved from it; edits not sent
// yet kept as a conflict copy. Up to this app's level: as before; damaged: as newer.
{
  const { APP_LEVEL } = await import('../src/caps');
  const newer = (cp: Project, rw = APP_LEVEL + 1) => (cp.rev = { updatedAt: 1, version: 1, rw });
  {
    const o = await open('editor', project());
    conflictCopies.length = 0;
    await o.colleagueEdits((cp) => {
      newer(cp);
      cp.notes[0].text = 'od novější verze';
    });
    eq('#140: f/rw above this level -> read-only, status says so, the change shown, no copy (nothing unsent)', [readOnly, statusEl().textContent.includes(NEWER_SHARED), local.notes[0].text, conflictCopies.length, o.s.engine.writeLevel()], [true, true, 'od novější verze', 0, APP_LEVEL + 1]);
    const w = o.localWrites();
    local.notes[0].text = 'moje úprava';
    ctrl.localEdit();
    ctrl.changed();
    await wait(250);
    priv.events().status('offline');
    priv.events().status('online');
    await o.colleagueEdits((cp) => (cp.notes[0].text = 'další od novější'));
    eq('#140: nothing sent by localEdit / changed / remote / reconnect; status stays', [o.localWrites() - w, statusEl().textContent.includes(NEWER_SHARED), readOnly], [0, true, true]);
    eq('#140: … the document has only the newer app\'s state', dump(o.s.engine.doc).includes('moje úprava'), false);
    const wl = o.localWrites();
    await ctrl.leave();
    eq('#140: leave() sends nothing either, and clears the mode', [o.localWrites() - wl, (ctrl as unknown as { docTooNew: boolean }).docTooNew, readOnly], [0, false, false]);
  }
  {
    // Edits shown but not sent yet (the 150 ms data timer) -> kept as a conflict copy.
    const o = await open('editor', project());
    conflictCopies.length = 0;
    local.notes[0].text = 'neodeslaná úprava';
    await o.colleagueEdits((cp) => newer(cp));
    eq('#140: unsent edits -> a conflict copy with them, nothing sent', [conflictCopies.length, conflictCopies[0]?.notes[0].text, dump(o.s.engine.doc).includes('neodeslaná úprava')], [1, 'neodeslaná úprava', false]);
    await ctrl.leave();
  }
  {
    // G4 2: an element's synopsis changed here and not sent yet is an unsent edit too -> in the copy.
    const o = await open('editor', project());
    conflictCopies.length = 0;
    local.blocks = local.blocks.map((b, i) => (i === 0 ? { ...b, synopsis: 'nová synopse' } : b));
    editorBlocks = clone(local.blocks);
    await o.colleagueEdits((cp) => newer(cp));
    eq('#140 (G4 2): an unsent synopsis -> a conflict copy with it', [conflictCopies.length, conflictCopies[0]?.blocks[0].synopsis], [1, 'nová synopse']);
    await ctrl.leave();
  }
  {
    // … a synopsis already sent is no unsent edit: no copy.
    const o = await open('editor', project());
    conflictCopies.length = 0;
    local.blocks = local.blocks.map((b, i) => (i === 0 ? { ...b, synopsis: 'odeslaná synopse' } : b));
    editorBlocks = clone(local.blocks);
    ctrl.localEdit();
    await o.colleagueEdits((cp) => newer(cp));
    eq('#140 (G4 2): a synopsis sent before -> no copy', [conflictCopies.length, readOnly], [0, true]);
    await ctrl.leave();
  }
  {
    // G4 2: duplicated elements in a newer app's document – reading doesn't remove them (no write).
    const o = await open('editor', project());
    const col = new SyncEngine();
    Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(o.s.engine.doc));
    const sv = Y.encodeStateVector(o.s.engine.doc);
    col.doc.getMap('f').set('rw', String(APP_LEVEL + 1));
    const first = col.doc.getArray<Y.Map<unknown>>('blocks').get(0);
    const dup = new Y.Map<unknown>();
    for (const [k, v] of first.entries()) dup.set(k, v instanceof Y.Text ? new Y.Text(v.toString()) : v);
    col.doc.getArray<Y.Map<unknown>>('blocks').push([dup]);
    const w = o.localWrites();
    const n0 = o.s.engine.doc.getArray('blocks').length;
    Y.applyUpdate(o.s.engine.doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
    await wait(80);
    await o.colleagueEdits((cp) => (cp.notes[0].text = 'ještě jednou'));
    eq('#140 (G4 2): a duplicate in a newer app\'s document – read-only, nothing written by reading', [readOnly, o.localWrites() - w, o.s.engine.doc.getArray('blocks').length - n0, new Set(local.blocks.map((b) => b.id)).size === local.blocks.length], [true, 0, 1, true]);
    await ctrl.leave();
  }
  {
    // Up to this app's level: as before.
    const o = await open('editor', project());
    await o.colleagueEdits((cp) => newer(cp, APP_LEVEL));
    const w = o.localWrites();
    local.notes[0].text = 'smím psát';
    ctrl.changed();
    await wait(250);
    eq('#140: f/rw up to this level -> edits sent as before', [readOnly, o.localWrites() > w, statusEl().textContent.includes(NEWER_SHARED)], [false, true, false]);
    const { nextRev } = await import('../src/caps');
    // D-132: this app's own first push already raised the level (it writes one list of lines); the next save has it.
    eq('#140 (G4 1, A): the document\'s level kept by the open project\'s next save', [o.s.engine.writeLevel(), nextRev(local).rw], [APP_LEVEL, APP_LEVEL]);
    await ctrl.leave();
  }
  {
    // Damaged: as newer (never taken for "anyone may write").
    const o = await open('editor', project());
    const col = new SyncEngine();
    Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(o.s.engine.doc));
    const sv = Y.encodeStateVector(o.s.engine.doc);
    col.doc.getMap('f').set('rw', 'poškozeno');
    Y.applyUpdate(o.s.engine.doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
    await wait(80);
    eq('#140: a damaged f/rw -> read-only', [readOnly, statusEl().textContent.includes(NEWER_SHARED)], [true, true]);
    await ctrl.leave();
  }
  {
    // The owner: a newer app's change is shown, but the file is not saved from it.
    const pid = 'p140';
    const proj = project();
    proj.share = { pid, owner: 'u1' };
    const o = await open('editor', proj);
    priv.info = { pid, title: 'Test', role: 'owner', link: 'edit', local: false, ownerName: '' };
    local.share = { pid, owner: 'u1' };
    fileChangedCalls = 0;
    await o.colleagueEdits((cp) => {
      newer(cp);
      cp.notes[0].text = 'od novější verze';
    });
    eq('#140: owner – shown, the file not saved from it', [local.notes[0].text, fileChangedCalls, readOnly], ['od novější verze', 0, true]);
    await ctrl.leave();
  }
  {
    // G4: the copy fails -> the unsent edits stay shown (the shared state not applied over them), Save as asked for.
    const o = await open('editor', project());
    conflictCopies.length = 0;
    conflictOk = false;
    local.notes[0].text = 'neodeslaná, kopie selže';
    await o.colleagueEdits((cp) => {
      newer(cp);
      cp.notes[0].text = 'od novější verze';
    });
    conflictOk = true;
    await o.colleagueEdits((cp) => (cp.notes[0].text = 'další od novější'));
    eq('#140 G4: the copy failed -> own edits stay shown, Save as asked for, nothing sent', [conflictCopies.length, local.notes[0].text, statusEl().textContent.includes('Uložit jako'), dump(o.s.engine.doc).includes('neodeslaná, kopie selže')], [1, 'neodeslaná, kopie selže', true, false]);
    await ctrl.leave();
  }
  {
    // G4: a read error and a status change keep the newer app's status; before the remote event is handled
    // (the level arrived, the timer not run yet) an edit sends nothing either.
    const o = await open('editor', project());
    const col = new SyncEngine();
    Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(o.s.engine.doc));
    const sv = Y.encodeStateVector(o.s.engine.doc);
    col.doc.getMap('f').set('rw', String(APP_LEVEL + 1));
    const w = o.localWrites();
    Y.applyUpdate(o.s.engine.doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
    local.notes[0].text = 'hned po příchodu';
    editorBlocks[0] = { ...editorBlocks[0], text: 'blok hned po příchodu' };
    ctrl.localEdit(); // synchronous: would send the block at once
    ctrl.changed();
    await wait(250);
    eq('#140 G4: an edit right after the level arrived – nothing sent, kept as a copy', [o.localWrites() - w, conflictCopies.length > 0 && conflictCopies[conflictCopies.length - 1].notes[0].text], [0, 'hned po příchodu']);
    (priv as unknown as { setStatus(s: string): void }).setStatus('online');
    eq('#140 G4: the status stays (also after a read error clears)', statusEl().textContent.includes(NEWER_SHARED), true);
    await ctrl.leave();
  }
  {
    // G4: the outbox keeps the items of a document a newer app writes (they wait for the update).
    const { yjsDelivery } = await import('../src/cloud/session');
    const doc = new Y.Doc();
    let sent = 0;
    const t = { sendBatch: async () => void sent++ } as unknown as Transport;
    const live = new Map([['pQ', { t, doc, canWrite: true, uid: 'u1' }]]);
    const item = { seq: 1, kind: 'yjs', key: 'pQ', payload: new Uint8Array([0, 0]), timestamp: 1, attempts: 0, uid: 'u1' } as never;
    doc.getMap('f').set('rw', String(APP_LEVEL + 1));
    const why = await yjsDelivery(live, 'w')([item], async () => undefined).then(() => 'delivered', (e: Error) => `${e.name}: ${e.message}`);
    eq('#140 G4: outbox – not delivered into a newer app\'s document (kept: NotReady)', [why.includes('novější verze'), sent], [true, 0]);
  }
  {
    // The engine: f/rw raised from a project's write level, never lowered or deleted.
    const e = new SyncEngine();
    const p = project();
    e.pushData(p);
    // D-185: what this app writes carries its format number – also without a level of the project.
    eq('#140 engine: no write level -> f/rw = the format number (D-185)', [e.doc.getMap('f').get('rw'), e.writeLevel()], [String(APP_LEVEL), APP_LEVEL]);
    p.rev = { updatedAt: 1, version: 1, rw: 2 };
    e.pushData(p);
    eq('#140 engine: rev.rw 2 -> f/rw stays at the format number', [e.doc.getMap('f').get('rw'), e.writeLevel()], [String(APP_LEVEL), APP_LEVEL]);
    {
      // Sent like any other edit (a local transaction – the session sends only those, G4).
      const e2 = new SyncEngine();
      const origins: unknown[] = [];
      e2.doc.on('update', (_u: Uint8Array, o: unknown) => origins.push(o));
      e2.pushData(p);
      const { LOCAL_ORIGIN } = await import('../src/cloud/engine');
      eq('#140 engine: f/rw written in a local transaction (sent)', [e2.writeLevel(), origins.length > 0 && origins.every((o) => o === LOCAL_ORIGIN)], [APP_LEVEL, true]);
      const e3 = new SyncEngine();
      e3.seed(p);
      eq('#140 engine: a shared project seeded at the format number (D-185)', e3.writeLevel(), APP_LEVEL);
      // Read into a project without a level (a guest's, an owner's older file): the stamp gets it (G4 1, A)
      const plain = project();
      eq('#140 engine: read – the document\'s level into the stamp (raised only, up to this app\'s level)', [e3.read(plain).rev?.rw, e3.read({ ...plain, rev: { updatedAt: 5, version: 3 } }).rev], [APP_LEVEL, { updatedAt: 5, version: 3, rw: APP_LEVEL }]);
      e3.doc.getMap('f').set('rw', String(APP_LEVEL + 1));
      eq('#140 engine: a level above this app never into the stamp (read-only session)', e3.read(plain).rev?.rw, undefined);
      const e4 = new SyncEngine();
      e4.seed(plain);
      e4.doc.getMap('f').delete('rw'); // a document of an app before levels
      eq('#140 engine: no level in the document – the stamp unchanged', [e4.read(plain).rev, e4.read({ ...plain, rev: { updatedAt: 1, version: 1, rw: 2 } }).rev?.rw], [plain.rev, 2]);
    }
    e.read(p);
    p.rev = { updatedAt: 1, version: 2 };
    e.pushData(p);
    eq('#140 engine: a project without rw never lowers or deletes it', e.doc.getMap('f').get('rw'), String(APP_LEVEL));
    e.doc.getMap('f').set('rw', '7');
    p.rev = { updatedAt: 1, version: 3, rw: 2 };
    e.pushData(p);
    eq('#140 engine: never lowered', e.writeLevel(), 7);
  }
}

// K10 (#31). Same as K4, but the owner also deletes card k2 offline: under the protection the deleted
// card's position and type go with it (no invisible orphans), the colleagues' others survive
{
  const pid = 'pK10';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  savedFiles.length = 0;
  saveOk = true;
  ctrl.noteLoaded(local);
  await wait(30);
  editOffline(local);
  deleteBeats(local.beatBoard, ['k2']);
  await trust(pid);
  await ctrl.openCloud(pid, true);
  await wait(150);
  const doc = priv.session!.engine.doc;
  const exp = EXPECT();
  delete (exp.bpos as Record<string, string>).k2;
  delete (exp.btype as Record<string, string>).k2;
  delete (exp.bedge as Record<string, string>).e1; // k2 -> k3: goes with k2 (D-111)
  delete exp.bscn.k2; // the scenes of k2 go with it (D-112)
  delete exp.btag.k2; // the tags of k2 go with it, also from an unknown section (D-143)
  eq('K10: deleted card k2 – beat, position, type and its link gone; k1 / k3 as expected', [doc.getMap('beats').has('k2'), canvasOf(doc)], [false, exp]);
  await ctrl.leave();
}

// CL1–CL7 (D-090 (4)). The canvas of an own shared project's file without it is locked from the load
// until the shared state of that load is shown; deciding by account, sharing and later loads
{
  const pid = 'pL1';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  savedFiles.length = 0;
  saveOk = true;
  lockCalls = 0;
  ctrl.noteLoaded(local);
  eq('CL1: loading the old file locks the canvas at once (before anything is awaited), host told', [ctrl.canvasLock(), lockCalls], ['connect', 1]);
  await wait(30);
  eq('CL1: the marks stored meanwhile change nothing (no extra call)', [ctrl.canvasLock(), lockCalls], ['connect', 1]);
  const user = (ctrl as unknown as { user: unknown }).user;
  (ctrl as unknown as { user: unknown }).user = null;
  const signin = ctrl.canvasLock();
  (ctrl as unknown as { user: unknown }).user = { uid: 'u7', name: 'Jiný', email: '', photo: null };
  const account = ctrl.canvasLock();
  (ctrl as unknown as { user: unknown }).user = user;
  eq('CL2: nobody signed in -> signin; another account -> account (stays locked)', [signin, account], ['signin', 'account']);
  await trust(pid);
  await ctrl.openCloud(pid, true);
  await wait(150);
  eq('CL1: the shared state shown -> unlocked, host told', [ctrl.canvasLock(), lockCalls], [null, 2]);
  // CL6: the same project loaded again (an old file again) -> locked again; another project -> not
  await ctrl.leave();
  ctrl.noteLoaded(normalizeProject(oldFile(pid)));
  const again = ctrl.canvasLock();
  ctrl.noteLoaded(normalizeProject(sharedProject()));
  eq('CL6: loaded again -> locked again; another project loaded -> unlocked', [again, ctrl.canvasLock()], ['connect', null]);
}
{
  // CL9: locked and nothing opened yet (offline); back online -> opened by itself, unlocked
  const pid = 'pCL9';
  await seedCanvas(pid);
  connectivity.report(false);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  await trust(pid);
  const before = ctrl.canvasLock();
  connectivity.report(true);
  await wait(300);
  eq('CL9: back online -> the shared project opened by itself, canvas unlocked', [before, ctrl.canvasLock(), priv.session !== null], ['connect', null, true]);
  await ctrl.leave();
  connectivity.report(false);
}
{
  // CL8: the shared state shown but saving the file fails -> unlocked (the canvas is complete now), the
  // marks stay (the file is still the old one)
  const pid = 'pCL8';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  await trust(pid);
  saveOk = false;
  await ctrl.openCloud(pid, true);
  await wait(150);
  eq('CL8: save failed -> unlocked, marks kept', [ctrl.canvasLock(), memMarks(ctrl, pid), await markRows(pid)], [null, ['bchr', 'bedge', 'bpos', 'bscn', 'bseq', 'btag', 'btype'], [true, true, true, true, true, true, true]]);
  saveOk = true;
  await ctrl.leave();
}
{
  // CL4: showing the shared state fails while opening (safe mode) -> stays locked
  const pid = 'pCL4';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  await trust(pid);
  uncaught.length = 0;
  failApply = true;
  await ctrl.openCloud(pid, true).catch(() => undefined);
  await wait(150);
  failApply = false;
  eq('CL4: showing failed -> still locked', ctrl.canvasLock(), 'connect');
  await ctrl.leave();
  uncaught.length = 0;
}
{
  // CL3: opening fails (offline, no local copy of the shared project) -> stays locked
  const pid = 'pL3';
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  await ctrl.openCloud(pid, true).catch(() => undefined);
  await wait(50);
  eq('CL3: opening failed -> still locked', ctrl.canvasLock(), 'connect');
  await ctrl.leave();
  eq('CL3: … also after leaving', ctrl.canvasLock(), 'connect');
  // CL7: sharing ended -> nothing to protect, unlocked
  (ctrl as unknown as { canvasUnshared(pid: string): void }).canvasUnshared(pid);
  eq('CL7: sharing ended -> unlocked', ctrl.canvasLock(), null);
}
{
  // CL5: a complete file, but a mark of another window / run in IndexedDB -> locked once it is read
  const pid = 'pL5';
  await putDoc({ key: canvasMarkKey(pid, 'bpos') });
  const f = teamCanvas();
  f.share = { pid, owner: 'u1' };
  local = normalizeProject(f);
  ctrl.noteLoaded(local);
  const before = ctrl.canvasLock();
  const calls = lockCalls;
  // The mark is read from IndexedDB in the background: awaited (up to 10 s), not assumed done in 30 ms (#363).
  for (let k = 0; k < 200 && ctrl.canvasLock() === null; k++) await wait(50);
  eq('CL5: complete file -> not locked at once; the stored mark read -> locked, host told', [before, ctrl.canvasLock(), lockCalls - calls], [null, 'connect', 1]);
  // CL2b: signing out / in changes the reason and tells the host (setUser)
  const setUser = (u: unknown) => (ctrl as unknown as { setUser(u: unknown): void }).setUser(u);
  const me = (ctrl as unknown as { user: unknown }).user;
  const c0 = lockCalls;
  setUser(null);
  const out = [ctrl.canvasLock(), lockCalls - c0];
  setUser(me);
  eq('CL2b: signed out -> signin (host told); signed in again -> connect (host told)', [out, ctrl.canvasLock(), lockCalls - c0], [['signin', 1], 'connect', 2]);
  await deleteDocs(canvasMarkKey(pid, 'bpos'));
  (ctrl as unknown as { canvasUnknown: Map<string, unknown> }).canvasUnknown.delete(pid);
  ctrl.noteLoaded(normalizeProject(sharedProject()));
}

// K4R. Restart: run 1 loads the old file (mark in IndexedDB) and edits offline; run 2 (a new controller,
// same device database) opens the shared project – with and without loading the file again
for (const reload of [true, false]) {
  const pid = reload ? 'pK4R' : 'pK4R2';
  await seedCanvas(pid);
  const run1 = normalizeProject(oldFile(pid));
  ctrl.noteLoaded(run1);
  await wait(30);
  editOffline(run1); // autosaved to the file
  const ctrl2 = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
  (ctrl2 as unknown as { user: unknown }).user = { uid: 'u1', name: 'Eva', email: '', photo: null };
  local = normalizeProject(clone(run1)); // run 2 reads the (now partial) file
  editorBlocks = clone(local.blocks);
  if (reload) ctrl2.noteLoaded(local);
  saveOk = true;
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl2.openCloud(pid, true);
  await wait(150);
  const s2 = (ctrl2 as unknown as { session: CollabSession }).session;
  eq(`K4R${reload ? '' : ' (no noteLoaded in run 2)'}: after a restart the colleagues' positions / types survive`, canvasOf(s2.engine.doc), EXPECT());
  await ctrl2.leave();
}

// K5a. Saving fails -> the marks stay; the next run (partial file) is still protected
{
  const pid = 'pK5a';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  editOffline(local);
  saveOk = false;
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  eq('K5a: not saved -> marks kept (IndexedDB + memory)', [await markRows(pid), memMarks(ctrl, pid)], [[true, true, true, true, true, true, true], ['bchr', 'bedge', 'bpos', 'bscn', 'bseq', 'btag', 'btype']]);
  await ctrl.leave();
  saveOk = true;
  // The colleagues meanwhile can't be seen; a restart with the still partial file: the marks protect it
  const partial = normalizeProject(oldFile(pid));
  editOffline(partial);
  partial.rev = { updatedAt: Date.now() + 900_000, version: 5 };
  const ctrl3 = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
  (ctrl3 as unknown as { user: unknown }).user = { uid: 'u1', name: 'Eva', email: '', photo: null };
  local = partial;
  editorBlocks = clone(local.blocks);
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl3.openCloud(pid, true);
  await wait(150);
  const s3 = (ctrl3 as unknown as { session: CollabSession }).session;
  eq('K5a: next run, partial file replayed again – still nothing deleted', canvasOf(s3.engine.doc), EXPECT());
  await ctrl3.leave();
}

// K5c. The project is loaded again (unknown canvas) while the file is being saved -> the marks stay
{
  const pid = 'pK5c';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  editOffline(local);
  saveOk = true;
  duringSave = () => ctrl.noteLoaded(normalizeProject(oldFile(pid)));
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  duringSave = null;
  eq('K5c: loaded again during the save -> marks kept', [await markRows(pid), memMarks(ctrl, pid)], [[true, true, true, true, true, true, true], ['bchr', 'bedge', 'bpos', 'bscn', 'bseq', 'btag', 'btype']]);
  await ctrl.leave();
}

// K6. No resurrection: a colleague deleted card k2 on the server; the owner's local copy is older.
// The protected replay must not bring k2's position / type back once the server state arrives.
{
  const pid = 'pK6';
  const S = await seedCanvas(pid);
  const srv = new SyncEngine();
  Y.applyUpdate(srv.doc, Y.encodeStateAsUpdate(S.doc));
  const sp = srv.read(teamCanvas());
  sp.beatBoard.beats = sp.beatBoard.beats.filter((b) => b.id !== 'k2');
  delete sp.beatBoard.canvas.pos!.k2;
  delete sp.beatBoard.canvas.type!.k2;
  srv.pushData(sp);
  eq('K6: precondition – k2 is gone on the server', [srv.doc.getMap('beats').has('k2'), srv.doc.getMap('bpos').has('k2'), srv.doc.getMap('btype').has('k2'), srv.doc.getMap('bscn').has('k2')], [false, false, false, false]);
  server.set(pid, Y.encodeStateAsUpdate(srv.doc));
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  editOffline(local);
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(100);
  connectivity.report(true);
  await wait(300);
  const doc = priv.session!.engine.doc;
  eq('K6: after the server state arrived, k2 is nowhere (no resurrection)', [doc.getMap('beats').has('k2'), doc.getMap('bpos').has('k2'), doc.getMap('btype').has('k2'), doc.getMap('bscn').has('k2')], [false, false, false, false]);
  eq('K6: …and the owner’s k1 change is there', [doc.getMap<string>('bpos').get('k1'), doc.getMap<string>('btype').get('k1')], [k1Moved(), '{"t":"note"}']);
  await ctrl.leave();
  const st = await stored(pid);
  eq('K6: nor in the copy stored on the device', [st?.includes('"beats/k2"'), st?.includes('"bpos/k2"'), st?.includes('"btype/k2"'), st?.includes('"bscn/k2"')], [false, false, false, false]);
  connectivity.report(false);
  server.delete(pid);
}

// K5d / K5e. Leaving the session / switching the project while the file is being saved -> marks stay
for (const how of ['leave', 'switch'] as const) {
  const pid = how === 'leave' ? 'pK5d' : 'pK5e';
  await seedCanvas(pid);
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  editOffline(local);
  saveOk = true;
  duringSave =
    how === 'leave'
      ? () => ctrl.leave()
      : () => {
          showOtherProject(); // another project is open now (not shared)
        };
  savedFiles.length = 0;
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  duringSave = null;
  eq(`K5${how === 'leave' ? 'd: session left' : 'e: other project opened'} during the save -> nothing saved, marks kept`, [savedFiles.length, await markRows(pid), memMarks(ctrl, pid)], [0, [true, true, true, true, true, true, true], ['bchr', 'bedge', 'bpos', 'bscn', 'bseq', 'btag', 'btype']]);
  await ctrl.leave();
}

// K5f. A file with only one canvas part (positions known, types missing) -> only that part is marked
for (const missing of ['type', 'pos', 'links', 'scenes', 'chrono', 'seq', 'tags'] as const) {
  const pid = { type: 'pK5f', pos: 'pK5g', links: 'pK5i', scenes: 'pK5j', chrono: 'pK5k', seq: 'pK5l', tags: 'pK5m' }[missing];
  await seedCanvas(pid);
  const f = oldFile(pid);
  const full = teamCanvas().beatBoard.canvas;
  // The other parts known (the links too – a file of this version); `links` missing = a file of the version before them (D-111).
  // `scenes` missing = a file of the version before them (D-112).
  // `chrono` missing = a file of the version before the chronology (D-119).
  const parts = { pos: clone(full.pos), type: clone(full.type), links: clone(full.links), scenes: clone(full.scenes), chrono: clone(full.chrono), seq: clone(full.seq), tags: clone(full.tags) };
  delete parts[missing];
  f.beatBoard.canvas = parts;
  local = normalizeProject(f);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  const what = { type: ['f: types missing -> only btype', [[false, true, false, false, false, false, false], ['btype']]], pos: ['g: positions missing -> only bpos', [[true, false, false, false, false, false, false], ['bpos']]], links: ['i: links missing -> only bedge', [[false, false, true, false, false, false, false], ['bedge']]], scenes: ['j: scenes missing -> only bscn', [[false, false, false, true, false, false, false], ['bscn']]], chrono: ['k: chronology missing -> only bchr', [[false, false, false, false, true, false, false], ['bchr']]], seq: ['l: sequences missing -> only bseq', [[false, false, false, false, false, true, false], ['bseq']]], tags: ['m: tags missing -> only btag', [[false, false, false, false, false, false, true], ['btag']]] } as const;
  eq(`K5${what[missing][0]} marked`, [await markRows(pid), memMarks(ctrl, pid)], what[missing][1]);
  editOffline(local);
  // Links unknown: the owner adds one offline -> a KNOWN but incomplete section; the team's links must stay.
  const added = missing === 'links' ? addLink(local.beatBoard, 'k3', 'k1', 'cause') : null;
  // Scenes unknown: the owner links k3 to a scene offline -> the team's k2 scenes must stay.
  if (missing === 'scenes') { addMoreScene(local.beatBoard, 'k3', 'sM'); addMoreScene(local.beatBoard, 'k3', 'sC'); }
  // Tags unknown (D-143): the owner tags k3 offline -> a KNOWN but incomplete section; the team's k2 tags must stay.
  if (missing === 'tags') setValue(local.beatBoard, 'k3', '-');
  const movedK1 = JSON.stringify(local.beatBoard.canvas.pos!.k1);
  saveOk = false; // keep the marks: this test is about what gets marked and protected
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  saveOk = true;
  eq(`K5${what[missing][0][0]}: the missing part is protected in the document`, canvasOf(priv.session!.engine.doc), { ...EXPECT(), bpos: { ...EXPECT().bpos, k1: movedK1 }, bedge: { ...EXPECT().bedge, ...(added ? { [added]: '{"f":"k3","t":"k1"}' } : {}) }, bscn: { ...EXPECT().bscn, ...(missing === 'scenes' ? { k3: '{"s":["sC"]}' } : {}) }, btag: { ...EXPECT().btag, ...(missing === 'tags' ? { k3: '{"v":"-"}' } : {}) } });
  await ctrl.leave();
}

// K5h. An own shared project WITHOUT marks (complete canvas): opening it saves nothing extra
{
  const pid = 'pK5h';
  await seedCanvas(pid);
  local = normalizeProject({ ...clone(teamCanvas()), share: { pid, owner: 'u1' }, rev: { updatedAt: 1, version: 1 } });
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await wait(30);
  savedFiles.length = 0;
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  await wait(150);
  eq('K5h: no marks -> no extra save of the file', [await markRows(pid), savedFiles.length], [[false, false, false, false, false, false, false], 0]);
  await ctrl.leave();
}

// K8. Sharing ended: the marks are forgotten with the local copy
{
  const pid = 'pK8';
  await putDoc({ key: canvasMarkKey(pid, 'bpos') });
  await putDoc({ key: canvasMarkKey(pid, 'btype') });
  await putDoc({ key: canvasMarkKey(pid, 'bedge') });
  await putDoc({ key: canvasMarkKey(pid, 'bscn') });
  await putDoc({ key: canvasMarkKey(pid, 'bchr') });
  await putDoc({ key: canvasMarkKey(pid, 'bseq') });
  await putDoc({ key: canvasMarkKey(pid, 'btag') });
  eq('K8: the marks are there before', await markRows(pid), [true, true, true, true, true, true, true]);
  await CollabSession.forget(pid, 'u1');
  eq('K8: forget(pid) removes the marks (also of the links, scenes and chronology)', await markRows(pid), [false, false, false, false, false, false, false]);
  await putDoc({ key: canvasMarkKey(pid, 'bseq') });
  await CollabSession.forget(pid, 'u1');
  eq('K8: forget(pid) removes the mark of the sequences (D-142)', !!(await getDoc(canvasMarkKey(pid, 'bseq'))), false);
  await putDoc({ key: canvasMarkKey(pid, 'btag') });
  await CollabSession.forget(pid, 'u1');
  eq('K8: forget(pid) removes the mark of the tags (D-143)', !!(await getDoc(canvasMarkKey(pid, 'btag'))), false);
}

// K9. IndexedDB fails for the marks: the same run is still protected (memory)
{
  const pid = 'pK9';
  await seedCanvas(pid);
  const docs = db.docs as unknown as { get: unknown; put: unknown };
  const [oget, oput] = [docs.get, docs.put];
  local = normalizeProject(oldFile(pid));
  editorBlocks = clone(local.blocks);
  const isMark = (k: unknown) => String((k as { key?: string })?.key ?? k).startsWith('canvas-unknown:');
  docs.get = function (this: unknown, k: unknown) {
    if (isMark(k)) throw new Error('IndexedDB nedostupná');
    return (oget as (k: unknown) => unknown).call(this, k);
  };
  docs.put = function (this: unknown, r: unknown) {
    if (isMark(r)) throw new Error('IndexedDB nedostupná');
    return (oput as (r: unknown) => unknown).call(this, r);
  };
  try {
    ctrl.noteLoaded(local);
    await wait(30);
    editOffline(local);
    await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('K9: marks can’t be stored – the colleagues’ positions / types still survive', canvasOf(priv.session!.engine.doc), EXPECT());
    await ctrl.leave();
  } finally {
    docs.get = oget;
    docs.put = oput;
  }
}

// B. Editor: reading the shared project fails -> nothing written either
{
  const pid = 'pB';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  const before = await stored(pid);
  const origRead = CollabSession.prototype.read;
  CollabSession.prototype.read = function () {
    CollabSession.prototype.read = origRead;
    throw new SyncReadError(new Error('poškozená sdílená data'));
  };
  alerts.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid);
  CollabSession.prototype.read = origRead;
  eq('B: read fails – stored shared document unchanged, nothing queued', [(await stored(pid)) === before, pushCalls, await outbox(pid)], [true, 0, 0]);
  eq('B: session left safely, error shown', [...leftSafely(), alerts.some((a) => a.includes('poškozená sdílená data'))], [...LEFT, true]);
}

// C. Owner: the read fails BEFORE the owner's intentional replay of a newer file -> nothing written
const ownerFile = (pid: string) => {
  const f = sharedProject();
  f.blocks[1].text = 'Verze ze souboru vlastníka.';
  f.notes[0].text = 'poznámka ze souboru';
  f.share = { pid, owner: 'u1' };
  f.rev = { updatedAt: Date.now() + 60_000, version: 2 }; // newer than the local shared copy -> replayed
  return f;
};
for (const failRead of [true, false]) {
  const pid = failRead ? 'pC' : 'pC2';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'owner');
  local = ownerFile(pid);
  editorBlocks = clone(local.blocks);
  const before = await stored(pid);
  breakBase = failRead;
  alerts.length = 0;
  pushCalls = 0;
  await trust(pid); // F6b: the file is what this device wrote, the shared copy unchanged since
  await ctrl.openCloud(pid, true);
  breakBase = false;
  if (failRead) {
    const after = await stored(pid);
    eq('C: owner, read fails before the replay – no write attempted, nothing queued', [pushCalls, await outbox(pid)], [0, 0]);
    eq('C: stored shared document unchanged (the file did not get in)', [after === before, after?.includes('Verze ze souboru')], [true, false]);
    eq('C: session left safely, the read error shown', [...leftSafely(), alerts.some((a) => a.includes('poškozený lokální stav'))], [...LEFT, true]);
  } else {
    // Control: the same setup without the failure really replays the owner's file (read -> push -> show).
    const doc = priv.session!.engine.doc;
    await wait(100);
    eq('C (control): without the failure the owner replay writes the newer file', [
      pushCalls > 0,
      (await outbox(pid)) > 0,
      (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
      JSON.parse(String(doc.getMap('notes').get('k1'))).text,
      editorBlocks[1].text,
      priv.loaded,
    ], [true, true, 'Verze ze souboru vlastníka.', 'poznámka ze souboru', 'Verze ze souboru vlastníka.', true]);
    await ctrl.leave();
  }
}

// D. Viewer: showing fails -> nothing written (a viewer never writes anyway)
{
  const pid = 'pD';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'viewer');
  showOtherProject();
  const before = await stored(pid);
  failLoad = true;
  alerts.length = 0;
  await ctrl.openCloud(pid);
  failLoad = false;
  eq('D: the load error was the reason', alerts.some((a) => a.includes('načtení selhalo')), true);
  eq('D: viewer, load fails – stored shared document unchanged, nothing queued', [(await stored(pid)) === before, await outbox(pid)], [true, 0]);
  eq('D: session left safely', leftSafely(), LEFT);
}

connectivity.report(true); // G, H: online, loaded from the server

// K1. Owner, online, no local copy: the file differs from the server only in its conflict list ->
//     no conflict copy (the lists are merged as a union), the file's records are kept and sent.
{
  const pid = 'pK1';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  const file = sharedProject();
  file.share = { pid, owner: 'u1' };
  file.mergeConflicts = [{ id: 'mck1x1', state: 'resolved', kind: 'text', kept: 'Moje.', other: 'Jeho.' }];
  local = clone(file);
  editorBlocks = clone(file.blocks);
  conflictCopies.length = 0;
  await ctrl.openCloud(pid, true);
  eq('K1: a difference only in the conflict list -> no conflict copy', conflictCopies.length, 0);
  ctrl.localEdit();
  ctrl.changed();
  await wait(250);
  eq("K1: the file's conflict records reach the shared document", priv.session?.engine.doc.getMap('cres').has('mck1x1'), true);
  await ctrl.leave();
}

// K1c. Owner, no common history: the conflict copy's record reaches the shared document right after
//      loading and the owner's file (no edit needed).
{
  const pid = 'pK1c';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  const file = sharedProject();
  file.blocks[1].text = 'Moje odlišná verze.';
  file.share = { pid, owner: 'u1' };
  local = clone(file);
  editorBlocks = clone(file.blocks);
  conflictCopies.length = 0;
  recordCopies = true;
  await ctrl.openCloud(pid, true);
  recordCopies = false;
  const doc = priv.session!.engine.doc;
  eq('K1c: one conflict copy; its record in the shared document and in the open project (to be saved)', [conflictCopies.length, [...doc.getMap('conflicts').values()].some((v) => String(v).includes('"src":"shared"')), (local.mergeConflicts ?? []).some((c) => c.kind === 'copy')], [1, true, true]);
  await ctrl.leave();
}

// G. Owner, online: a colleague's change arrives while the conflict copy is being saved (not loaded yet).
//    It must be shown, kept in the document and never overwritten by a later local write.
{
  const pid = 'pG';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  // The owner's file differs and has no common history with the server -> a conflict copy is saved.
  const file = sharedProject();
  file.blocks[1].text = 'Verze ze souboru.';
  file.share = { pid, owner: 'u1' };
  local = clone(file);
  editorBlocks = clone(file.blocks);
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, server.get(pid)!);
  const cp = col.read(sharedProject());
  let shownDuring = '';
  let loadedDuring: boolean | null = null;
  duringConflictCopy = async () => {
    duringConflictCopy = null;
    const s = priv.session!;
    const sv = Y.encodeStateVector(s.engine.doc);
    cp.notes[0].text = 'změna kolegy během otevírání';
    col.pushData(cp);
    Y.applyUpdate(s.engine.doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
    await wait(80); // the remote event runs now – before the load has finished
    shownDuring = local.notes[0]?.text ?? '';
    loadedDuring = priv.loaded;
  };
  conflictCopies.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid, true);
  const doc = priv.session!.engine.doc;
  eq('G: the incoming change was read and shown during opening (not loaded yet)', [loadedDuring, shownDuring], [false, 'změna kolegy během otevírání']);
  eq("G: after opening the editor shows the latest state incl. the colleague's change", [priv.loaded, local.notes[0].text, editorBlocks[1].text], [true, 'změna kolegy během otevírání', 'Jana čeká na vlak.']);
  eq("G: the owner's version is kept as a conflict copy", conflictCopies.map((c) => c.blocks[1].text), ['Verze ze souboru.']);
  eq('#115: kept under the account the opening started with', copyAccounts[copyAccounts.length - 1], (ctrl as unknown as { user: { uid: string } | null }).user?.uid ?? null);
  // One push only after loading (sends the conflict copy's record, K1c); it changes nothing else.
  eq('G: no local write during opening – the document equals the colleague’s', [pushCalls, dump(doc) === dump(col.doc)], [1, true]);
  ctrl.localEdit();
  ctrl.changed();
  await wait(250);
  eq('G: later local writes do not overwrite the colleague’s change', [dump(doc) === dump(col.doc), JSON.parse(String(doc.getMap('notes').get('k1'))).text], [true, 'změna kolegy během otevírání']);
  editorBlocks = editorBlocks.map((b) => (b.id === 'x2' ? { ...b, text: 'Jana čeká na vlak. Přijíždí.' } : b));
  ctrl.localEdit();
  await wait(300);
  eq('G: a real owner edit is sent, the colleague’s change stays', [
    (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
    JSON.parse(String(doc.getMap('notes').get('k1'))).text,
    (sent.get(pid) ?? 0) + (await outbox(pid)) > 0,
  ], ['Jana čeká na vlak. Přijíždí.', 'změna kolegy během otevírání', true]);
  await ctrl.leave();
}

// H. Editor, online: showing the shared project fails -> nothing sent to the server, nothing queued
{
  const pid = 'pH';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'editor');
  showOtherProject();
  failLoad = true;
  pushCalls = 0;
  alerts.length = 0;
  await ctrl.openCloud(pid);
  failLoad = false;
  await wait(250);
  eq('H: the load error was the reason (after connecting)', alerts.some((a) => a.includes('načtení selhalo')), true);
  eq('H: online, load fails – nothing sent or queued', [pushCalls, sent.get(pid) ?? 0, await outbox(pid)], [0, 0, 0]);
  eq('H: the stored copy has only the server state', (await stored(pid)) === dump(S.doc), true);
  eq('H: session left safely', leftSafely(), LEFT);
}

// I. Local room (startLocal): showing the room's document fails -> the session ends without sending
//    the open project into the room, and the error is thrown on
{
  const room = 'zkouska';
  const S = seeded(sharedProject());
  // Another window hosting the room (test-only): answers 'hello' with its document, records updates.
  const ch = new BroadcastChannel(`aidraft-collab-${room}`);
  const updates: string[] = [];
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t: string; from: string; u?: string };
    if (m.t === 'hello') ch.postMessage({ t: 'state', from: 'okno-hostitele', to: m.from, u: Buffer.from(Y.encodeStateAsUpdate(S.doc)).toString('base64') });
    if (m.t === 'update') updates.push(m.u!);
  };
  showOtherProject();
  failLoad = true;
  pushCalls = 0;
  let thrownLocal: unknown = null;
  try {
    await ctrl.startLocal(room, false);
  } catch (e) {
    thrownLocal = e;
  }
  failLoad = false;
  await wait(100);
  ch.close();
  eq('I: startLocal, load fails – error thrown on, nothing sent into the room', [thrownLocal instanceof Error && thrownLocal.message, pushCalls, updates.length], ['načtení selhalo', 0, 0]);
  eq('I: session left safely, the other project stays open', [...leftSafely(), local.meta.title], [...LEFT, 'Můj jiný projekt']);
}
// I2. Local room limits (#381): the hosting window waits only briefly (a later answer is not taken – it shows
//     its own project), a joining window waits up to 3 s before it reports an empty room.
{
  const room = 'limity';
  const S = seeded(sharedProject());
  const ch = new BroadcastChannel(`aidraft-collab-${room}`);
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t: string; from: string };
    const u = Buffer.from(Y.encodeStateAsUpdate(S.doc)).toString('base64');
    // (the channel may be closed by then: the test does not wait for this answer)
    if (m.t === 'hello') setTimeout(() => {
      try {
        ch.postMessage({ t: 'state', from: 'pomale-okno', to: m.from, u });
      } catch {
        /* closed */
      }
    }, 1000);
  };
  showOtherProject();
  await ctrl.startLocal(room, true);
  eq('I2: host – an answer after 1 s is not taken, its own project is the room\'s', [priv.session !== null, editorBlocks.map((b) => b.text)], [true, ['INT. BYT - DEN', 'Úplně jiný projekt.']]);
  await ctrl.leave();
  ch.close();
  showOtherProject();
  alerts.length = 0;
  const t0 = Date.now();
  await ctrl.startLocal('prazdna-mistnost', false);
  await wait(0);
  eq('I2: joining an empty room – told after waiting about 3 s', [Date.now() - t0 >= 2900, alerts.some((a) => a.includes('zatím nikdo není')), priv.session === null], [true, true, true]);
}


// ==================================================================== L. Switching the project while a
// shared project is being opened (F7, D-033): the stale opening must write / show / delete nothing.
/** A gate: `wait` resolves when `open()` is called (or after 3 s, so a broken test can't hang). */
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((r) => {
    open = r;
    setTimeout(r, 3000);
  });
  return { wait, open };
};
/** Pauses the next getDoc of `share:<pid>` (the first wait of openCloud). */
function pauseShareInfo(pid: string) {
  const g = gate();
  const docs = db.docs as unknown as { get: (k: unknown) => unknown };
  const orig = docs.get;
  docs.get = function (this: unknown, k: unknown) {
    if (k === `share:u1:${pid}`) {
      docs.get = orig;
      return g.wait.then(() => orig.call(this, k));
    }
    return orig.call(this, k);
  };
  return g;
}
/** Pauses the next loadPersisted (the session exists already). */
function pauseLoadPersisted() {
  const g = gate();
  const orig = CollabSession.prototype.loadPersisted;
  CollabSession.prototype.loadPersisted = async function (this: CollabSession) {
    CollabSession.prototype.loadPersisted = orig;
    await g.wait;
    return orig.call(this);
  };
  return g;
}
/** main.ts opening project B: beforeSwitch -> cloud.leave(), then loadProject(B) (noteLoaded first). */
async function switchTo(p: Project, withLeave = true) {
  if (withLeave) await ctrl.leave();
  ctrl.noteLoaded(p);
  local = p;
  editorBlocks = clone(p.blocks);
}
const projectB = () => {
  const b = newProject([B('b1', 'scene', 'INT. KANCELÁŘ - DEN'), B('b2', 'action', 'Úplně jiný projekt B.')]);
  b.meta.title = 'Projekt B';
  b.rev = { updatedAt: Date.now() + 3_600_000, version: 7 }; // newer than any local shared copy
  return b;
};
/** The owner's file of shared project `pid`, newer than its local copy (an opening would replay it). */
const ownerOf = (pid: string) => {
  const f = sharedProject();
  f.share = { pid, owner: 'u1' };
  f.rev = { updatedAt: Date.now() + 60_000, version: 2 };
  return f;
};
async function seedShared(pid: string, role: 'owner' | 'editor') {
  const S = seeded(sharedProject());
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, role);
}
/** Nothing of the stale opening happened: shared copy and outbox untouched, B open, no session. */
async function untouched(pid: string, before: string | null, q0: number) {
  return [(await stored(pid)) === before, (await outbox(pid)) - q0, pushCalls, local.meta.title, priv.session === null, readOnly];
}
const UNTOUCHED = [true, 0, 0, 'Projekt B', true, false];

// L1 / L2. Owner, offline: project B opened (with leave) while A waits for its share info / its local copy
for (const where of ['share info', 'local copy'] as const) {
  const pid = where === 'share info' ? 'pL1' : 'pL2';
  await seedShared(pid, 'owner');
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  const before = await stored(pid);
  const q0 = await outbox(pid);
  const g = where === 'share info' ? pauseShareInfo(pid) : pauseLoadPersisted();
  pushCalls = 0;
  alerts.length = 0;
  const opening = ctrl.openCloud(pid, true);
  await wait(20);
  await switchTo(projectB());
  g.open();
  const result = await opening;
  await wait(500);
  eq(`L${where === 'share info' ? 1 : 2}: B opened while A waited for its ${where} – A untouched, B stays, no session`, [result, ...(await untouched(pid, before, q0)), alerts.length], [false, ...UNTOUCHED, 0]);
}

// L3. The start-up gap: B loaded WITHOUT leave() (reconnect began after beforeSwitch) – still stale
{
  const pid = 'pL3';
  await seedShared(pid, 'owner');
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  const before = await stored(pid);
  const q0 = await outbox(pid);
  const g = pauseShareInfo(pid);
  pushCalls = 0;
  const opening = ctrl.openCloud(pid, true);
  await wait(20);
  await switchTo(projectB(), false);
  g.open();
  await opening;
  await wait(500);
  eq('L3: B loaded without leave() while A was opening – A untouched, B stays', await untouched(pid, before, q0), UNTOUCHED);
}

// L4. Guest: B opened while a colleague's project waits (share info, then local copy) – B is never replaced
for (const where of ['share info', 'local copy'] as const) {
  const pid = where === 'share info' ? 'pL4' : 'pL4b';
  await seedShared(pid, 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  const g = where === 'share info' ? pauseShareInfo(pid) : pauseLoadPersisted();
  loadSharedCalls = 0;
  pushCalls = 0;
  const before = await stored(pid);
  const q0 = await outbox(pid);
  const opening = ctrl.openCloud(pid);
  await wait(20);
  await switchTo(projectB());
  g.open();
  await opening;
  await wait(500);
  eq(`L4: guest, B opened during the ${where} – the shared project is not loaded over B, nothing written`, [loadSharedCalls, local.meta.title, priv.session === null, pushCalls, (await stored(pid)) === before, (await outbox(pid)) - q0], [0, 'Projekt B', true, 0, true, 0]);
}

// L5. Online, no local copy: B opened while A connects – the connection is stopped, nothing sent
{
  const pid = 'pL5';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  connectivity.report(true);
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  const g = gate();
  ftGate.set(pid, g.wait);
  pushCalls = 0;
  conflictCopies.length = 0;
  const opening = ctrl.openCloud(pid, true);
  // B is opened once A is connecting (its transport started, held at the gate) – awaited (up to 10 s),
  // not assumed reached in 50 ms: on a busy machine B came before A connected at all (#363).
  for (let k = 0; k < 200 && !ftStarts.get(pid); k++) await wait(50);
  await switchTo(projectB());
  g.open();
  await opening;
  await wait(200);
  ftGate.delete(pid);
  eq('L5: online, B opened while A connected – connection stopped (no listener left), nothing sent or copied', [
    ftStarts.get(pid),
    ftStops.get(pid),
    sent.get(pid) ?? 0,
    pushCalls,
    conflictCopies.length,
    local.meta.title,
    priv.session === null,
  ], [1, 1, 0, 0, 0, 'Projekt B', true]);
  connectivity.report(false);
  server.delete(pid);
}

// L6. Online owner: B opened while the conflict copy of A is being saved – A is not shown in B
{
  const pid = 'pL6';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  connectivity.report(true);
  local = ownerOf(pid);
  local.blocks[1].text = 'Jiná verze ze souboru.'; // differs from the server -> conflict copy
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  duringConflictCopy = () => switchTo(projectB());
  pushCalls = 0;
  await ctrl.openCloud(pid, true);
  duringConflictCopy = null;
  await wait(200);
  eq('L6: B opened during the conflict copy – B stays, nothing sent, session stopped', [local.meta.title, pushCalls, sent.get(pid) ?? 0, priv.session === null, ftStops.get(pid) ?? 0], ['Projekt B', 0, 0, true, 1]);
  connectivity.report(false);
  server.delete(pid);
}

// L7. Two openings at once (double click in the Hub): the later one wins, the earlier one writes nothing
for (const order of ['later finishes first', 'earlier finishes first'] as const) {
  const [pa, px] = order === 'later finishes first' ? ['pL7a', 'pL7x'] : ['pL7b', 'pL7y'];
  await seedShared(pa, 'editor');
  await seedShared(px, 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  const beforeA = await stored(pa);
  const g = pauseShareInfo(pa);
  loadSharedCalls = 0;
  const a = ctrl.openCloud(pa);
  await wait(20);
  const x = ctrl.openCloud(px);
  if (order === 'later finishes first') {
    await x;
    g.open();
    await a;
  } else {
    g.open();
    await Promise.all([a, x]);
  }
  await wait(100);
  eq(`L7 (${order}): only the later opening is shown and live`, [(priv.info as { pid: string } | null)?.pid, priv.loaded, loadSharedCalls, (await stored(pa)) === beforeA], [px, true, 1, true]);
  await ctrl.leave();
}

// L8. A stale opening fails ("deleted") while another session is live: the live one and B's share stay
{
  const live = 'pL8x';
  await seedShared(live, 'owner');
  local = ownerOf(live);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  const g = pauseShareInfo('pL8gone'); // no local copy, offline -> throws once released
  await cacheShare('pL8gone', 'owner');
  const stale = ctrl.openCloud('pL8gone');
  await wait(20);
  await ctrl.openCloud(live, true);
  alerts.length = 0;
  g.open();
  await stale;
  await wait(100);
  eq('L8: a stale opening fails – the live session, the open project and its share are untouched, no alert', [(priv.info as { pid: string } | null)?.pid, priv.loaded, local.share?.pid, alerts.length], [live, true, live, 0]);
  await ctrl.leave();
}

// L9. A colleague's project from before a restart is not reopened over a project opened meanwhile
{
  await seedShared('pL9', 'editor');
  priv.pendingShared = 'pL9';
  await switchTo(projectB());
  loadSharedCalls = 0;
  await ctrl.reconnect();
  eq('L9: pendingShared dropped by loading B – reconnect opens nothing', [priv.pendingShared, loadSharedCalls, priv.session === null, local.meta.title], [null, 0, true, 'Projekt B']);
}

// L10. Collaborators' changes arriving for a session that no longer belongs to the open project are not shown
{
  const o = await open('editor', project());
  ctrl.noteLoaded(projectB()); // B loaded (no leave yet)
  local = projectB();
  editorBlocks = clone(local.blocks);
  applyRemoteCalls = 0;
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy – nepatří do B'));
  eq('L10: a remote change of the old session is not shown in B', [applyRemoteCalls, local.meta.title], [0, 'Projekt B']);
  await ctrl.leave();
}

// L3b / L5b. B loaded WITHOUT leave() while A reads its local copy / connects (the session exists already)
for (const where of ['local copy', 'connecting'] as const) {
  const pid = where === 'local copy' ? 'pL3b' : 'pL5b';
  if (where === 'local copy') await seedShared(pid, 'owner');
  else {
    server.set(pid, Y.encodeStateAsUpdate(seeded(sharedProject()).doc));
    await cacheShare(pid, 'owner');
    connectivity.report(true);
  }
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  const before = await stored(pid);
  const q0 = await outbox(pid);
  const g = where === 'local copy' ? pauseLoadPersisted() : gate();
  if (where === 'connecting') ftGate.set(pid, g.wait);
  pushCalls = 0;
  applyRemoteCalls = 0;
  conflictCopies.length = 0;
  const opening = ctrl.openCloud(pid, true);
  await wait(50);
  await switchTo(projectB(), false);
  g.open();
  const result = await opening;
  await wait(300);
  ftGate.delete(pid);
  eq(`L${where === 'local copy' ? '3b' : '5b'}: B loaded without leave() while A ${where === 'local copy' ? 'read its local copy' : 'connected'} – nothing of A written or shown, B not copied`, [result, pushCalls, applyRemoteCalls, conflictCopies.length, where === 'local copy' ? (await stored(pid)) === before : !(await stored(pid))?.includes('Projekt B'), (await outbox(pid)) - q0, local.meta.title, priv.session === null], [false, 0, 0, 0, true, 0, 'Projekt B', true]);
  if (where === 'connecting') {
    connectivity.report(false);
    server.delete(pid);
  }
}

// L11. The user leaves (e.g. "Opustit") while a shared project is being opened: the opening ends
{
  await seedShared('pL11', 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  const g = pauseShareInfo('pL11');
  loadSharedCalls = 0;
  const opening = ctrl.openCloud('pL11');
  await wait(20);
  await ctrl.leave();
  g.open();
  await opening;
  eq('L11: leave() during the opening – nothing opened afterwards', [loadSharedCalls, priv.session === null, local.meta.title], [0, true, 'Můj jiný projekt']);
}

// L8b. A stale opening FAILS (offline, nothing stored) while another session is live: no leave, no alert
{
  const live = 'pL8y';
  await seedShared(live, 'owner');
  local = ownerOf(live);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  const g = pauseShareInfo('pL8none'); // nothing cached -> throws once released
  const stale = ctrl.openCloud('pL8none');
  await wait(20);
  await ctrl.openCloud(live, true);
  const s = priv.session;
  alerts.length = 0;
  g.open();
  await stale;
  await wait(100);
  eq('L8b: a stale opening that fails leaves the live session alone, no alert', [priv.session === s, priv.loaded, alerts.length], [true, true, 0]);
  await ctrl.leave();
}

// L12. A session that no longer belongs to the open project doesn't block reconnecting the new one
{
  await open('editor', project()); // session of an earlier project
  const pid = 'pL12';
  await seedShared(pid, 'owner');
  const f = ownerOf(pid);
  ctrl.noteLoaded(f); // the owner's shared project B is loaded now
  local = f;
  editorBlocks = clone(f.blocks);
  await ctrl.reconnect();
  eq('L12: reconnect replaces the stale session with the open project’s live copy', [(priv.info as { pid: string } | null)?.pid, priv.loaded], [pid, true]);
  await ctrl.leave();
}

// SO1 / SO2 (#48, D-071). Another window of this device edits the own shared project: this (read-only)
// window never opens its live copy as the owner – also not at sign-in (watch → reconnect).
{
  const pid = 'pSO1';
  await seedShared(pid, 'owner');
  const f = ownerOf(pid);
  ctrl.noteLoaded(f);
  local = f;
  editorBlocks = clone(f.blocks);
  mayOpenOwn = false;
  loadSharedCalls = 0;
  const copies = conflictCopies.length;
  await ctrl.reconnect();
  eq('SO1: read-only window – reconnect opens no owner session (no reconcile, no conflict copy)', [priv.session === null, priv.info, loadSharedCalls, conflictCopies.length - copies], [true, null, 0, 0]);
  alerts.length = 0;
  await ctrl.startSharing();
  await wait(10);
  eq('SO3: read-only window – „Sdílet“ creates no live copy (told to share from the other window)', [priv.session === null, priv.info, local.share?.pid ?? null, alerts.length === 1 && alerts[0].includes('upravuje v jiném okně')], [true, null, pid, true]);
  // #144: a newer EZDraft's project (read-only too): told why – not "another window".
  shareBlocked = 'Projekt uložila novější verze EZDraftu – sdílet ho půjde po aktualizaci EZDraftu.';
  alerts.length = 0;
  await ctrl.startSharing();
  await wait(10);
  eq('#144: „Sdílet“ a newer app\'s project – its own message, no live copy', [priv.session === null, priv.info, alerts], [true, null, [shareBlocked]]);
  shareBlocked = null;
  mayOpenOwn = true;
  await ctrl.reconnect();
  eq('SO2: editing here again – reconnect opens the live copy', [(priv.info as { pid: string } | null)?.pid, priv.loaded], [pid, true]);
  await ctrl.leave();
}

// L13. Guest opened from the local copy: the shown project belongs to the session -> colleagues' changes are shown
{
  const pid = 'pL13';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  await ctrl.openCloud(pid);
  const doc = priv.session!.engine.doc;
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(doc));
  const cp = col.read(clone(local));
  cp.notes[0].text = 'nová poznámka kolegy';
  const sv = Y.encodeStateVector(doc);
  col.pushData(cp);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
  await wait(120);
  eq('L13: guest – a colleague change is shown (the session belongs to the loaded shared project)', local.notes[0]?.text, 'nová poznámka kolegy');
  await ctrl.leave();
}

// L14. "Deleted" reported by a session other than the current one never ends the current session
{
  await open('editor', project());
  const s = priv.session;
  const other = (priv as unknown as { events(m: () => unknown): { gone(): void } }).events(() => ({}));
  other.gone();
  await wait(50);
  eq('L14: gone() of another (stopped) session – the current session stays', priv.session === s, true);
  await ctrl.leave();
}

// L15. A session that finished opening, then ANOTHER project is loaded without leave(): the session ends
// and nothing of the new project ever reaches the shared one (D-033, G4 finding Z1)
{
  const pid = 'pL15';
  await seedShared(pid, 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  await ctrl.openCloud(pid);
  eq('L15: precondition – the colleague’s project is open and live', [priv.loaded, local.meta.title], [true, 'Sdílený film']);
  await wait(500);
  const before = await stored(pid);
  const q0 = await outbox(pid);
  pushCalls = 0;
  const b = projectB();
  ctrl.noteLoaded(b); // e.g. a Drive download finished after the reconnect at start-up
  local = b;
  editorBlocks = clone(b.blocks);
  const endedAtOnce = priv.session === null;
  ctrl.localEdit();
  ctrl.changed();
  await wait(300);
  await ctrl.leave();
  eq('L15: loading B ends the session at once; B is never written into the shared project', [endedAtOnce, pushCalls, (await stored(pid)) === before, (await outbox(pid)) - q0, (await stored(pid))?.includes('Projekt B')], [true, 0, true, 0, false]);
}

// L16. Showing a colleague's project fails AFTER the load began (noteLoaded ran): the error is reported
{
  const pid = 'pL16';
  await seedShared(pid, 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  failAfterLoad = true;
  alerts.length = 0;
  pushCalls = 0;
  const r = await ctrl.openCloud(pid);
  failAfterLoad = false;
  eq('L16: the failure is reported (not swallowed as "stale"), session left, nothing sent', [r, alerts.some((a) => a.includes('nepodařilo otevřít')), priv.session === null, pushCalls], [false, true, true, 0]);
}

// L7c. Two clicks while a session runs: the later click wins even if the earlier one's leave() ends later
{
  await open('editor', project()); // a running session s0 – its stop takes a while
  await seedShared('pL7c', 'editor');
  await seedShared('pL7d', 'editor');
  const first = ctrl.openCloud('pL7c'); // waits for s0 to stop
  const second = ctrl.openCloud('pL7d'); // its leave() returns at once
  await Promise.all([first, second]);
  await wait(100);
  eq('L7c: the later click wins', [(priv.info as { pid: string } | null)?.pid, priv.loaded], ['pL7d', true]);
  await ctrl.leave();
}

// L18. The owner's opening over a project that is not this shared one (no / another share) does nothing
{
  await seedShared('pL18', 'owner');
  const b = projectB();
  ctrl.noteLoaded(b);
  local = b;
  editorBlocks = clone(b.blocks);
  pushCalls = 0;
  const r = await ctrl.openCloud('pL18', true);
  eq('L18: own opening while another project is open – refused, nothing sent', [r, pushCalls, priv.session === null, local.meta.title], [false, 0, true, 'Projekt B']);
}

// L19. Stopped while queueing its offline edits for the server: no live listener / presence stays
{
  const pid = 'pL19';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  // The local copy has an edit the server lacks -> start() queues it
  const mine = new SyncEngine();
  Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(S.doc));
  const mp = mine.read(sharedProject());
  mp.notes[0].text = 'offline úprava';
  mine.pushData(mp);
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(mine.doc) });
  await cacheShare(pid, 'editor');
  connectivity.report(true);
  const { syncQueue } = await import('../src/local/syncqueue');
  const g = gate();
  const origEnq = syncQueue.enqueue;
  let reached = false;
  (syncQueue as unknown as { enqueue: unknown }).enqueue = async function (this: unknown, ...a: unknown[]) {
    (syncQueue as unknown as { enqueue: unknown }).enqueue = origEnq;
    reached = true;
    await g.wait;
    return (origEnq as (...x: unknown[]) => unknown).apply(this, a);
  };
  const s0 = new CollabSession(new FirestoreTransport(pid, { uid: 'u1', name: 'Eva', email: '', photo: null } as never, true), 'editor', { uid: 'u1', name: 'Eva', photo: null, color: '#000' }, { remote() {}, peers() {}, status() {} }, pid);
  await s0.loadPersisted();
  const starting = s0.start().catch((e) => e);
  for (let i = 0; i < 100 && !reached; i++) await wait(5);
  const stopsBefore = ftStops.get(pid) ?? 0;
  await s0.stop();
  g.open();
  const err = await starting;
  eq('L19: stopped while queueing – start() fails, the transport is stopped, not connected', [reached, err instanceof Error, (ftStops.get(pid) ?? 0) - stopsBefore, s0.isConnected], [true, true, 1, false]);
  connectivity.report(false);
  server.delete(pid);
}

// ==================================================================== M. F6 (D-034 a): the owner's file follows
// the shared project – collaborators' changes shown in the owner's app are saved to the file, so replaying
// the file later (signed out, offline, after a restart) never deletes them.
/** A colleague's change arriving in the open session (as from the network). */
async function colleagueChange(edit: (cp: Project) => void) {
  const doc = priv.session!.engine.doc;
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(doc));
  const cp = col.read(clone(local));
  edit(cp);
  const sv = Y.encodeStateVector(doc);
  col.pushBlocks(cp.blocks);
  col.pushData(cp);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
  await wait(150);
}

// M1. The F6 scenario: colleague adds a block, edits text, adds a beat and a note; owner leaves, edits the
// file offline later and opens the shared project again -> everything of the colleague is still there.
{
  const pid = 'pM1';
  await seedShared(pid, 'owner');
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  fileOnDisk = null;
  fileChangedCalls = 0;
  await ctrl.openCloud(pid, true);
  await colleagueChange((cp) => {
    cp.blocks.push({ id: 'c1', type: 'action', text: 'Odstavec kolegy.' });
    cp.blocks[1].text = 'Jana čeká na vlak – upravil kolega.';
    cp.beatBoard.beats.push({ id: 'cb1', title: 'Beat kolegy', text: '', color: '', laneId: 'lane1', start: 3, length: 4, comments: [] });
    cp.notes.push({ id: 'cn1', blockId: 'x1', start: 0, end: 4, quote: 'EXT.', tag: 'tfix', text: 'poznámka kolegy 2', author: 'Jan', created: '', draft: '', resolved: false, replies: [] });
  });
  eq('M1: the colleague’s change is shown and the owner’s file is saved', [local.blocks.some((b) => b.id === 'c1'), fileChangedCalls > 0, !!(fileOnDisk as Project | null)?.blocks.some((b) => b.id === 'c1')], [true, true, true]);
  await ctrl.synced();
  await wait(50);
  await ctrl.leave();
  // Later: the owner opens the FILE (signed out / offline), edits it, then the shared project again.
  const file = normalizeProject(clone((fileOnDisk as Project | null) ?? ownerOf(pid)));
  file.blocks.push({ id: 'o1', type: 'action', text: 'Offline úprava vlastníka.' });
  file.rev = { updatedAt: Date.now() + 600_000, version: 9 };
  await wroteFile(JSON.stringify(file)); // the offline edit saved by this device
  local = file;
  editorBlocks = clone(file.blocks);
  ctrl.noteLoaded(file);
  await ctrl.openCloud(pid, true);
  await wait(150);
  const doc = priv.session!.engine.doc;
  const d = dump(doc);
  eq('M1: after the replay the shared project has the colleague’s block, text, beat and note AND the owner’s edit', [
    d.includes('Odstavec kolegy.'),
    d.includes('upravil kolega'),
    doc.getMap('beats').has('cb1'),
    doc.getMap('notes').has('cn1'),
    d.includes('Offline úprava vlastníka.'),
  ], [true, true, true, true, true]);
  await ctrl.leave();
}

// M2. Nothing really changed (shown content equals the open project) -> no save
{
  const pid = 'pM2';
  await seedShared(pid, 'owner');
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await ctrl.openCloud(pid, true);
  await wait(50);
  fileChangedCalls = 0;
  applyRemoteCalls = 0;
  // A real update from a colleague that sets a value to what it already is (no content change)
  {
    const doc = priv.session!.engine.doc;
    const col = new SyncEngine();
    Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(doc));
    const sv = Y.encodeStateVector(doc);
    const notes = col.doc.getMap<string>('notes');
    for (const [k, v] of notes.entries()) notes.set(k, v);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
    await wait(150);
  }
  eq('M2: an update without a content change is shown but the file is not saved again', [applyRemoteCalls > 0, fileChangedCalls], [true, 0]);
  await ctrl.leave();
}

// M3. A guest never saves (the project belongs to the colleague)
{
  const pid = 'pM3';
  await seedShared(pid, 'editor');
  showOtherProject();
  ctrl.noteLoaded(local);
  await ctrl.openCloud(pid);
  fileChangedCalls = 0;
  await colleagueChange((cp) => (cp.notes[0].text = 'změna pro hosta'));
  eq('M3: guest – change shown, nothing saved', [local.notes[0].text, fileChangedCalls], ['změna pro hosta', 0]);
  await ctrl.leave();
}

// M4. Online owner, no local copy, file differs: the conflict copy FAILS -> the shared state is not shown
{
  const pid = 'pM4';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  connectivity.report(true);
  local = ownerOf(pid);
  local.blocks[1].text = 'Moje verze ze souboru.';
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  conflictOk = false;
  conflictCopies.length = 0;
  fileChangedCalls = 0;
  alerts.length = 0;
  pushCalls = 0;
  const r = await ctrl.openCloud(pid, true);
  conflictOk = true;
  eq('M4: conflict copy not kept -> own version stays open, nothing saved / sent, session left, error shown', [
    r,
    local.blocks[1].text,
    fileChangedCalls,
    pushCalls,
    priv.session === null,
    alerts.some((a) => a.includes('konfliktní kopii')),
  ], [false, 'Moje verze ze souboru.', 0, 0, true, true]);
  connectivity.report(false);
  server.delete(pid);
}

// M5 / M6. The conflict copy fails WHILE a colleague's change arrives: the own version stays shown and
// nothing is saved; the local copy created by this opening is dropped (the next opening tries again)
{
  const pid = 'pM5';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  connectivity.report(true);
  local = ownerOf(pid);
  local.blocks[1].text = 'Moje verze ze souboru.';
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  conflictOk = false;
  fileChangedCalls = 0;
  pushCalls = 0;
  duringConflictCopy = async () => {
    await colleagueChange((cp) => cp.blocks.push({ id: 'k9', type: 'action', text: 'Kolega píše během otevírání.' }));
  };
  const r = await ctrl.openCloud(pid, true);
  duringConflictCopy = null;
  conflictOk = true;
  await wait(100);
  eq('M5: colleague change during a failed conflict copy – own version shown, nothing saved or sent', [r, local.blocks[1].text, local.blocks.some((b) => b.id === 'k9'), fileChangedCalls, pushCalls], [false, 'Moje verze ze souboru.', false, 0, 0]);
  eq('M6: the local copy this opening created is gone – the next opening keeps the own version again', await stored(pid), null);
  connectivity.report(false);
  server.delete(pid);
}

// M7. Safe mode (showing the changes failed): the owner's file is not saved
{
  const pid = 'pM7';
  await seedShared(pid, 'owner');
  local = ownerOf(pid);
  editorBlocks = clone(local.blocks);
  ctrl.noteLoaded(local);
  await ctrl.openCloud(pid, true);
  fileChangedCalls = 0;
  failApply = true;
  uncaught.length = 0;
  await colleagueChange((cp) => (cp.notes[0].text = 'změna, kterou nejde zobrazit'));
  failApply = false;
  eq('M7: showing failed -> safe mode, the file is not saved', [fileChangedCalls, readOnly], [0, true]);
  await ctrl.leave();
}

// M8. Opening with the shared copy newer than the file: the shown shared state is saved to the file
// once the opening is done (not during it)
{
  const pid = 'pM8';
  await seedShared(pid, 'owner');
  const f = ownerOf(pid);
  f.blocks[1].text = 'Starší verze v souboru.';
  f.rev = { updatedAt: 1, version: 1 }; // older than the local shared copy -> the shared copy wins
  local = f;
  editorBlocks = clone(f.blocks);
  ctrl.noteLoaded(f);
  fileChangedCalls = 0;
  fileOnDisk = null;
  await ctrl.openCloud(pid, true);
  eq('M8: shared copy newer – shown, and the file is saved with it after the opening', [local.blocks[1].text, fileChangedCalls, (fileOnDisk as Project | null)?.blocks[1].text], ['Jana čeká na vlak.', 1, 'Jana čeká na vlak.']);
  await ctrl.leave();
}

// ------------------------------------------------------------------ F6b (D-066): decided by content
{
  const { workPrint: wp } = await import('../src/cloud/ownersync');
  const B0 = () => {
    const f = sharedProject();
    return f;
  };
  /** The shared copy on this device (y:) = `shared`; the device's prints; the open file = `file`. */
  async function setup(pid: string, shared: Project, file: Project, prints: { synced?: Project | null; syncedLoc?: string; wrote?: Project | null }) {
    await deleteDocs(`synced:${pid}`, `wrote:${fileLoc}`);
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(seeded(shared).doc) });
    await cacheShare(pid, 'owner');
    if (prints.synced) await putDoc({ key: `synced:${pid}`, content: wp(prints.synced), version: prints.syncedLoc ?? fileLoc! });
    if (prints.wrote) await putDoc({ key: `wrote:${fileLoc}`, content: wp(prints.wrote), version: fileLoc! });
    file.share = { pid, owner: 'u1' };
    local = normalizeProject(clone(file));
    editorBlocks = clone(local.blocks);
    ctrl.noteLoaded(local);
    fileAt = null;
    conflictCopies.length = 0;
    conflictOk = true;
    fileChangedCalls = 0;
    await wait(20);
  }
  const has = (d: string, id: string) => d.includes(`"${id}"`);
  const withBlock = (p: Project, id: string, text: string) => {
    const q = clone(p);
    q.blocks.push(B(id, 'action', text));
    return q;
  };

  // F1. Only the file changed and it is what this device wrote – replayed, even though it is OLDER
  {
    const pid = 'pF1';
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    file.rev = { updatedAt: 1, version: 1 }; // older than the shared copy on the device
    await setup(pid, B0(), file, { synced: B0(), wrote: file });
    const q0 = await outbox(pid);
    await ctrl.openCloud(pid, true);
    await wait(150);
    const d = dump(priv.session!.engine.doc);
    eq('F6b F1: only the file changed (this device wrote it) -> replayed although older, queued, no copy', [has(d, 'o1'), (await outbox(pid)) > q0, conflictCopies.length], [true, true, 0]);
    await ctrl.leave();
  }
  // #140 (G4): a newer app writes the shared project – the owner's changed file is never replayed into it:
  // kept as a copy once (not again at the next opening of the same file), the status says why
  {
    const { APP_LEVEL } = await import('../src/caps');
    const pid = 'pF140';
    const shared = B0();
    shared.rev = { updatedAt: 1, version: 1, rw: APP_LEVEL + 1 };
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    const q0 = await outbox(pid);
    await ctrl.openCloud(pid, true);
    await wait(150);
    const d = dump(priv.session!.engine.doc);
    eq('#140 F: the owner\'s file not replayed (nothing queued), kept as one copy, read-only, the status says why', [has(d, 'o1'), (await outbox(pid)) - q0, conflictCopies.length, conflictCopies[0]?.blocks.some((b) => b.id === 'o1'), readOnly, statusEl().textContent.includes(NEWER_SHARED)], [false, 0, 1, true, true, true]);
    await ctrl.leave();
    local = normalizeProject(clone(file));
    local.share = { pid, owner: 'u1' };
    editorBlocks = clone(local.blocks);
    ctrl.noteLoaded(local);
    conflictCopies.length = 0;
    await wait(20);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('#140 F: the same file opened again -> no second copy', [conflictCopies.length, statusEl().textContent.includes(NEWER_SHARED)], [0, true]);
    await ctrl.leave();
  }
  // #140 (G4 1, A): the document's write level alone (the file the same as the shared state) – the open
  // project gets it and the owner's file is saved with it (an older app then opens it read-only)
  {
    const { APP_LEVEL, nextRev } = await import('../src/caps');
    const pid = 'pF140b';
    const shared = B0();
    shared.rev = { updatedAt: 1, version: 1, rw: APP_LEVEL };
    const file = B0();
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('#140 (G4 1, A): the level alone -> the open project has it, the file is saved (with it)', [local.rev?.rw, fileChangedCalls > 0, nextRev(local).rw, conflictCopies.length], [APP_LEVEL, true, APP_LEVEL, 0]);
    await ctrl.leave();
  }
  // F2. Only the shared copy changed – shown, nothing of the file replayed, even though the file is NEWER
  {
    const pid = 'pF2';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    shared.notes = [];
    const file = B0();
    file.rev = { updatedAt: Date.now() + 600_000, version: 9 };
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    const before = await stored(pid);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F2: only the shared copy changed -> shown (colleague block in, deleted note gone), document unchanged, no copy', [local.blocks.some((b) => b.id === 'c1'), local.notes.length, dump(priv.session!.engine.doc) === before, conflictCopies.length, fileChangedCalls > 0], [true, 0, true, 0, true]);
    await ctrl.synced();
    await wait(50);
    eq('F6b F2: the saved file is the shared state -> remembered as synchronised', (await getDoc(`synced:${pid}`))?.content, wp(local));
    await ctrl.leave();
  }
  // F3. Both changed – the file kept as a conflict copy (with its edit), the shared state shown, recorded
  {
    const pid = 'pF3';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    recordCopies = true;
    let roDuring: boolean | null = null;
    duringConflictCopy = async () => {
      roDuring = readOnly;
    };
    await ctrl.openCloud(pid, true);
    await wait(150);
    duringConflictCopy = null;
    recordCopies = false;
    eq('F6b F3: read-only while the copy is saved (nothing typed is lost), editable after', [roDuring, readOnly], [true, false]);
    await ctrl.synced();
    await wait(50);
    eq('F6b F3: after the copy the file follows the shared state and is remembered as synchronised', [fileChangedCalls > 0, !!fileOnDisk && (fileOnDisk as Project).blocks.some((b) => b.id === 'c1'), (await getDoc(`synced:${pid}`))?.content === wp(local)], [true, true, true]);
    const d = dump(priv.session!.engine.doc);
    eq('F6b F3: both changed -> 1 conflict copy with the owner\'s edit; shared shown; the edit not in the document; the copy recorded and sent', [conflictCopies.length, conflictCopies[0]?.blocks.some((b) => b.id === 'o1'), local.blocks.some((b) => b.id === 'c1'), has(d, 'o1'), (local.mergeConflicts ?? []).some((c) => c.kind === 'copy'), priv.session!.engine.doc.getMap('conflicts').size > 0], [1, true, true, false, true, true]);
    await ctrl.leave();
  }
  // F3b (#33 point 7). After the copy the file is saved AT ONCE (not after the autosave's 1.5 s / 5 s):
  // closed before the autosave, the next opening finds the shared state in the file – no second copy.
  {
    const pid = 'pF3b';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    laterAutosave = true;
    fileOnDisk = null;
    savedFiles.length = 0;
    await ctrl.openCloud(pid, true);
    await ctrl.synced();
    await wait(80);
    eq('#33 E1: after the copy the file is saved at once with the shared state, remembered as synchronised', [conflictCopies.length, savedFiles.length, !!fileOnDisk && (fileOnDisk as Project).blocks.some((b) => b.id === 'c1'), !!fileOnDisk && (fileOnDisk as Project).blocks.some((b) => b.id === 'o1'), (await getDoc(`synced:${pid}`))?.content === wp(local), (await getDoc(`synced:${pid}`))?.version === fileLoc], [1, 1, true, false, true, true]);
    // The window closes now (before any autosave); the project is opened again from its file.
    await ctrl.leave();
    local = normalizeProject(clone(fileOnDisk ?? file));
    editorBlocks = clone(local.blocks);
    ctrl.noteLoaded(local);
    conflictCopies.length = 0;
    await wait(20);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('#33 E1: opened again -> no second conflict copy, the shared state shown', [conflictCopies.length, local.blocks.some((b) => b.id === 'c1')], [0, true]);
    await ctrl.leave();
    laterAutosave = false;
  }
  // F3c (#33). The save after the copy fails – the file stays unsaved (retried by the autosave), the
  // print unchanged; another project loaded meanwhile – nothing saved into its location.
  {
    const pid = 'pF3c';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    laterAutosave = true;
    saveOk = false;
    savedFiles.length = 0;
    fileOnDisk = null;
    await ctrl.openCloud(pid, true);
    await ctrl.synced();
    await wait(80);
    saveOk = true;
    eq('#33 E4: save after the copy failed -> marked unsaved (fileChanged), file and print unchanged', [conflictCopies.length, fileChangedCalls > 0, savedFiles.length, fileOnDisk, (await getDoc(`synced:${pid}`))?.content === wp(B0())], [1, true, 0, null, true]);
    await ctrl.leave();

    const pid2 = 'pF3d';
    await setup(pid2, shared, file, { synced: B0(), wrote: file });
    savedFiles.length = 0;
    fileOnDisk = null;
    const other = normalizeProject(clone(B0()));
    duringConflictCopy = async () => {
      // Another project loaded while the copy is saved (D-033): the opening is stale.
      local = other;
      ctrl.noteLoaded(other);
    };
    await ctrl.openCloud(pid2, true);
    await wait(80);
    duringConflictCopy = null;
    eq('#33 E3: another project loaded meanwhile -> nothing saved', [savedFiles.length, fileOnDisk], [0, null]);
    await ctrl.leave();
    laterAutosave = false;
  }
  // F3e (#33). The session left / another project loaded WHILE the file is saved after the copy – nothing
  // written (never the shared state into another project's location, D-033), the print unchanged.
  for (const [pid, what] of [['pF3e', 'leave'], ['pF3f', 'other']] as const) {
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    laterAutosave = true;
    savedFiles.length = 0;
    fileOnDisk = null;
    duringSave = async () => {
      duringSave = null;
      if (what === 'leave') await ctrl.leave();
      else {
        local = normalizeProject(clone(B0()));
        ctrl.noteLoaded(local);
      }
    };
    await ctrl.openCloud(pid, true);
    await wait(80);
    duringSave = null;
    eq(`#33 E5 (${what}): changed while saving after the copy -> nothing written, print unchanged`, [conflictCopies.length, savedFiles.length, fileOnDisk, (await getDoc(`synced:${pid}`))?.content === wp(B0())], [1, 0, null, true]);
    await ctrl.leave();
    laterAutosave = false;
  }
  // F4. Both changed and the copy fails – the own version stays, nothing of the device deleted
  {
    const pid = 'pF4';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    const before = await stored(pid);
    const syncedBefore = (await getDoc(`synced:${pid}`))?.content;
    conflictOk = false;
    const ok = await ctrl.openCloud(pid, true);
    await wait(100);
    conflictOk = true;
    eq('F6b F4: copy failed -> not opened, own version shown, local shared copy and print kept, file not saved', [ok, local.blocks.some((b) => b.id === 'o1'), local.blocks.some((b) => b.id === 'c1'), (await stored(pid)) === before, (await getDoc(`synced:${pid}`))?.content === syncedBefore, fileChangedCalls, priv.session === null, readOnly], [false, true, false, true, true, 0, true, false]);
  }
  // F4b (#33 point 2). The copy fails with a reason – ONE message, with the reason and its consequence;
  // the opening with the local shared copy (the server path throws the same copyFailed error).
  {
    const pid = 'pF4b';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    conflictOk = false;
    conflictError = 'disk je plný (test)';
    alerts.length = 0;
    const ok = await ctrl.openCloud(pid, true);
    await wait(100);
    conflictOk = true;
    conflictError = null;
    const said = alerts.filter((a) => a.includes('konfliktní kopii'));
    eq(`#33 C1: copy failed -> one message with the reason, not opened, own version shown`, [ok, alerts.length, said.length, said[0]?.includes('disk je plný (test)'), local.blocks.some((b) => b.id === 'o1')], [false, 1, 1, true, true]);
  }
  // F5. No print (first opening after the update) and the file differs, older – a copy, nothing lost
  {
    const pid = 'pF5';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    file.rev = { updatedAt: 1, version: 1 };
    await setup(pid, shared, file, {});
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F5: no print, the file differs (older) -> conflict copy with its edit, shared shown', [conflictCopies.length, conflictCopies[0]?.blocks.some((b) => b.id === 'o1'), local.blocks.some((b) => b.id === 'c1')], [1, true, true]);
    await ctrl.leave();
  }
  // F6. Only the conflict list differs – no copy, the lists joined and sent
  {
    const pid = 'pF6';
    const file = B0();
    file.mergeConflicts = [{ id: 'mcf6a1', state: 'open', kind: 'value', place: { col: 'f', item: 'meta', field: 'title' }, kept: 'A', other: 'B' }];
    await setup(pid, B0(), file, {});
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F6: only the conflict list differs -> no copy, the record kept and sent', [conflictCopies.length, (local.mergeConflicts ?? []).some((c) => c.id === 'mcf6a1'), priv.session!.engine.doc.getMap('conflicts').has('mcf6a1')], [0, true, true]);
    await ctrl.synced();
    await wait(50);
    eq('F6b F6: the joined list saved to the file (the same work) -> remembered as synchronised', (await getDoc(`synced:${pid}`))?.content, wp(B0()));
    await ctrl.leave();
  }
  // F7. The file came from elsewhere (another device / a backup): not what this device wrote -> a copy
  {
    const pid = 'pF7';
    const file = withBlock(B0(), 'o1', 'Ze zálohy.');
    await setup(pid, B0(), file, { synced: B0(), wrote: B0() });
    const before = await stored(pid);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F7: only the file changed but not by this device -> conflict copy, the document unchanged', [conflictCopies.length, dump(priv.session!.engine.doc) === before], [1, true]);
    await ctrl.leave();
  }
  // F8. Save as: the print belongs to another location -> never a replay of the old file
  {
    const pid = 'pF8';
    const file = withBlock(B0(), 'o1', 'Starý soubor.');
    await setup(pid, B0(), file, { synced: B0(), syncedLoc: 'local:/jinde/Jinde.aidraft.json', wrote: file });
    const before = await stored(pid);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F8: a print of another location -> copy, the document unchanged', [conflictCopies.length, dump(priv.session!.engine.doc) === before], [1, true]);
    await ctrl.leave();
  }
  // F9. The print is written only when the file is the shared state; another location / project never
  {
    const pid = 'pF9';
    await setup(pid, B0(), B0(), {});
    fileAt = JSON.stringify(local);
    await ctrl.openCloud(pid, true);
    await ctrl.synced();
    await wait(50);
    eq('F6b F9: the opened file is the shared state -> print written for this location', [(await getDoc(`synced:${pid}`))?.content === wp(local), (await getDoc(`synced:${pid}`))?.version], [true, fileLoc]);
    await deleteDocs(`synced:${pid}`);
    ctrl.noteFile('local:/jinde/Jinde.aidraft.json', JSON.stringify(local));
    ctrl.noteFile(fileLoc!, JSON.stringify(withBlock(local, 'zz', 'Jiný obsah.')));
    await ctrl.synced();
    eq('F6b F9: another location / content that isn\'t the shared state -> nothing written', !!(await getDoc(`synced:${pid}`)), false);
    // The local shared copy can't be stored -> no print
    const put = db.docs.put.bind(db.docs);
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('y:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    ctrl.noteFile(fileLoc!, JSON.stringify(local));
    await ctrl.synced();
    (db.docs as unknown as { put: unknown }).put = put;
    eq('F6b F9: the local shared copy not stored -> no print', !!(await getDoc(`synced:${pid}`)), false);
    await ctrl.leave();
    ctrl.noteFile(fileLoc!, JSON.stringify(local));
    await ctrl.synced();
    eq('F6b F9: no session -> no print', !!(await getDoc(`synced:${pid}`)), false);
    fileAt = null;
  }
  // F10. A file saved by an old version (no canvas) that otherwise is the shared state: the same, no copy
  {
    const pid = 'pF10';
    const shared = teamCanvas();
    const file = clone(shared);
    delete (file.beatBoard as { canvas?: unknown }).canvas;
    await setup(pid, shared, file, {});
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F10: old file without the canvas, otherwise the shared state -> no copy, canvas kept', [conflictCopies.length, Object.keys(local.beatBoard.canvas.pos ?? {}).sort()], [0, ['k1', 'k2', 'k3']]);
    await ctrl.leave();
  }
  // F11. Online, no local copy (y:): a file changed by this device is never replayed over the server
  //      (nothing to replay into) – kept as a copy; a file unchanged since the print -> shown, no copy
  {
    connectivity.report(true);
    const pid = 'pF11';
    const S = seeded(withBlock(B0(), 'c1', 'Odstavec kolegy.'));
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, B0(), file, { synced: withBlock(B0(), 'c1', 'Odstavec kolegy.'), wrote: file });
    await deleteDocs(`y:u1:${pid}`);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F11: online, no local copy, only the file changed -> conflict copy with the edit, server state shown', [conflictCopies.length, conflictCopies[0]?.blocks.some((b) => b.id === 'o1'), local.blocks.some((b) => b.id === 'c1'), local.blocks.some((b) => b.id === 'o1')], [1, true, true, false]);
    await ctrl.leave();
    const pid2 = 'pF11b';
    server.set(pid2, Y.encodeStateAsUpdate(seeded(withBlock(B0(), 'c2', 'Další odstavec.')).doc));
    await setup(pid2, B0(), B0(), { synced: B0() });
    await deleteDocs(`y:u1:${pid2}`);
    await ctrl.openCloud(pid2, true);
    await wait(150);
    eq('F6b F11: online, no local copy, the file unchanged since the print -> shown, no copy', [conflictCopies.length, local.blocks.some((b) => b.id === 'c2')], [0, true]);
    await ctrl.leave();
  }
  // F13. The print is never written for a collaborator (not the owner) or a local room
  {
    const pid = 'pF13';
    await seedShared(pid, 'editor');
    local = ownerOf(pid);
    editorBlocks = clone(local.blocks);
    ctrl.noteLoaded(local);
    await ctrl.openCloud(pid);
    await wait(100);
    ctrl.noteFile(fileLoc!, JSON.stringify(local));
    await ctrl.synced();
    eq('F6b F13: a collaborator -> no print', !!(await getDoc(`synced:${pid}`)), false);
    await ctrl.leave();
  }
  // F14. A restored backup that is exactly what this device once wrote, while the location was later
  //      verified to hold the newer shared state: never replayed over the colleagues' work – a copy
  {
    const pid = 'pF14';
    const X = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    // The newer state X was seen in the location (opened, the same as the shared copy) -> print + seen
    await setup(pid, X, X, { wrote: B0() });
    fileAt = JSON.stringify(local);
    await ctrl.openCloud(pid, true);
    await ctrl.synced();
    await wait(50);
    await ctrl.leave();
    fileAt = null;
    // The old backup W (= what this device wrote long ago) restored into the location
    const W = B0();
    W.share = { pid, owner: 'u1' };
    local = normalizeProject(clone(W));
    editorBlocks = clone(local.blocks);
    ctrl.noteLoaded(local);
    conflictCopies.length = 0;
    const before = await stored(pid);
    await ctrl.openCloud(pid, true);
    await wait(150);
    eq('F6b F14: a restored older file -> conflict copy, the colleague\'s block stays in the document', [conflictCopies.length, dump(priv.session!.engine.doc) === before, has(dump(priv.session!.engine.doc), 'c1')], [1, true, true]);
    await ctrl.leave();
  }
  // F4b. The copy fails while the open project changed in place (a colleague's change shown): the own
  //      version is shown again
  {
    const pid = 'pF4b';
    const shared = withBlock(B0(), 'c1', 'Odstavec kolegy.');
    const file = withBlock(B0(), 'o1', 'Úprava vlastníka.');
    await setup(pid, shared, file, { synced: B0(), wrote: file });
    conflictOk = false;
    duringConflictCopy = async () => {
      local.blocks.push(B('k9', 'action', 'Zobrazeno během kopie.'));
    };
    await ctrl.openCloud(pid, true);
    duringConflictCopy = null;
    conflictOk = true;
    await wait(50);
    eq('F6b F4b: failed copy, the open project changed meanwhile -> the own version shown again', [local.blocks.some((b) => b.id === 'o1'), local.blocks.some((b) => b.id === 'k9')], [true, false]);
  }
  // F12. Sharing ended: the print forgotten with the local copy
  {
    const { CollabSession: CS } = await import('../src/cloud/session');
    await putDoc({ key: 'synced:pF12', content: 'x', version: fileLoc! });
    await CS.forget('pF12', 'u1');
    eq('F6b F12: forget drops the print', !!(await getDoc('synced:pF12')), false);
  }

  // #742: closed right after writing – the copy in the device is behind, the queue has the edits
  {
    const { deviceHas, toHeld, noteHeld, heldNow, reachOf } = await import('../src/cloud/heldstate');
    /** Edits `texts` of the second paragraph one after another, each queued; `theirs`: a collaborator's text just before them. */
    const written = async (pid: string, texts: string[], theirs = '', from = B0()) => {
      const w = seeded(from);
      const seed = Y.encodeStateAsUpdate(w.doc);
      server.set(pid, seed);
      if (theirs) {
        const c = new SyncEngine();
        Y.applyUpdate(c.doc, seed);
        const cp = c.read(B0());
        cp.blocks[1].text = theirs;
        c.pushBlocks(cp.blocks);
        server.set(pid, Y.encodeStateAsUpdate(c.doc));
        Y.applyUpdate(w.doc, server.get(pid)!);
      }
      const updates: Uint8Array[] = [];
      w.doc.on('update', (u: Uint8Array) => updates.push(u));
      const states: Project[] = [];
      const held: string[] = [];
      for (const t of texts) {
        const p = w.read(B0());
        p.blocks[1].text = t;
        w.pushBlocks(p.blocks);
        states.push(clone(w.peek(B0())));
        held.push(toHeld(pid, reachOf(w.doc)));
      }
      return { seed, updates, states, held };
    };
    const T = ['Jana čeká na vlak. Prší', 'Jana čeká na vlak. Prší a', 'Jana čeká na vlak. Prší a fouká.'];
    const open742 = async (pid: string, w: Awaited<ReturnType<typeof written>>, file: Project, prints: Parameters<typeof setup>[3], role: 'owner' | 'editor' = 'owner', keep = w.updates.length) => {
      await setup(pid, B0(), file, prints);
      // As the store writes it: how far the file goes is known.
      const i = w.states.indexOf(prints.wrote as Project);
      if (i >= 0) await putDoc({ key: `wrote:${fileLoc}`, content: wp(w.states[i]), version: fileLoc!, info: { held: w.held[i] } });
      await putDoc({ key: `y:u1:${pid}`, state: w.seed });
      await cacheShare(pid, role);
      for (const payload of w.updates.slice(0, keep)) await db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: Date.now(), attempts: 0, uid: 'u1' });
      alerts.length = 0;
      fileOnDisk = null;
      if (role === 'editor') {
        showOtherProject();
        ctrl.noteLoaded(local);
      }
      const ok = await ctrl.openCloud(pid, role === 'owner');
      const at = local.blocks[1].text;
      await wait(80);
      return [ok, at, local.blocks[1].text, conflictCopies.length];
    };
    for (const online of [false, true]) {
      connectivity.report(online);
      const on = online ? 'online' : 'offline';
      const fine = [true, T[2], T[2], 0];
      let pid = `pQ1${on}`;
      let w = await written(pid, T);
      eq(`#742 own project, the file saved with everything (${on}): shown whole, no copy`, await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] }), fine);
      eq(`#742 … nothing written again (${on})`, (await outbox(pid)) <= w.updates.length, true);
      await ctrl.leave();
      pid = `pQ2${on}`;
      w = await written(pid, T);
      eq(`#742 … not saved any more (${on}): shown whole, no copy`, await open742(pid, w, B0(), { synced: B0(), wrote: B0() }), fine);
      eq(`#742 … and the file gets it (${on})`, (fileOnDisk as Project | null)?.blocks[1].text, T[2]);
      await ctrl.leave();
      pid = `pQ3${on}`;
      w = await written(pid, T);
      eq(`#742 … saved while it was written on (${on}): shown whole, no copy`, await open742(pid, w, w.states[1], { synced: B0(), wrote: w.states[1] }), fine);
      await ctrl.leave();
      // The same content the device didn't write there (a restored backup …) stays a conflict copy (D-066).
      pid = `pQ4${on}`;
      w = await written(pid, T);
      eq(`#742 … that content from elsewhere (${on}): kept as a copy as before`, await open742(pid, w, w.states[1], { synced: B0(), wrote: w.states[2] }), [true, T[2], T[2], 1]);
      await ctrl.leave();
      // The last words never got into the queue (a crash, a slow computer): filled in from the file, sent like any others.
      pid = `pQ13${on}`;
      w = await written(pid, T);
      eq(`#742 the last words never got into the queue (${on}): shown whole, no copy`, await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] }, 'owner', 1), fine);
      eq(`#742 … in the shared project once (${on})`, priv.session!.peek(local).blocks[1].text, T[2]);
      await ctrl.leave();
      // … the window's backup has them, the file is older.
      pid = `pQ14${on}`;
      w = await written(pid, T);
      await setup(pid, B0(), B0(), { synced: B0(), wrote: B0() });
      await putDoc({ key: `y:u1:${pid}`, state: w.seed });
      await db.sync_queue.add({ kind: 'yjs', key: pid, payload: w.updates[0], timestamp: Date.now(), attempts: 0, uid: 'u1' });
      const backup = normalizeProject({ ...clone(w.states[2]), share: { pid, owner: 'u1' } });
      noteHeld(backup, w.held[2]);
      local = backup;
      editorBlocks = clone(local.blocks);
      ctrl.noteLoaded(local);
      eq(`#742 … from the window's backup (${on})`, [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, T[2], 0]);
      await ctrl.leave();
      // A backup made before the last edits that did get into the queue.
      pid = `pQ15${on}`;
      w = await written(pid, T);
      await setup(pid, B0(), B0(), { synced: B0(), wrote: B0() });
      await putDoc({ key: `y:u1:${pid}`, state: w.seed });
      for (const payload of w.updates) await db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: Date.now(), attempts: 0, uid: 'u1' });
      const older = normalizeProject({ ...clone(w.states[1]), share: { pid, owner: 'u1' } });
      noteHeld(older, w.held[1]);
      local = older;
      editorBlocks = clone(local.blocks);
      ctrl.noteLoaded(local);
      eq(`#742 … an older backup: the shared copy is shown (${on})`, [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, T[2], 0]);
      await ctrl.leave();
      pid = `pQ5${on}`;
      w = await written(pid, T);
      eq(`#742 a colleague's project (${on}): shown whole at once`, await open742(pid, w, B0(), {}, 'editor'), fine);
      await ctrl.leave();
    }
    // The edits follow up on a colleague's words the copy didn't get any more: decided once the server answers.
    const C = 'Jana čeká na vlak. Prší';
    const U = [`${C} a fouká`, `${C} a fouká.`];
    for (const [name, file, wrote] of [['everything saved', 1, 1], ['saved while it was written on', 0, 0]] as const) {
      const pid = `pQ6${file}`;
      const w = await written(pid, U, C);
      eq(`#742 edits after a colleague's words, ${name}: whole, no copy`, await open742(pid, w, w.states[file], { synced: B0(), wrote: w.states[wrote] }), [true, U[1], U[1], 0]);
      await ctrl.leave();
    }
    for (const more of [false, true]) {
      // Sent and gone from the queue, the copy still behind: the server is asked, nothing is written a second time.
      const pid = `pQ16${more}`;
      const w = await written(pid, T);
      const at = new SyncEngine();
      Y.applyUpdate(at.doc, w.seed);
      for (const u of w.updates) Y.applyUpdate(at.doc, u);
      if (more) {
        const cp = at.read(B0());
        cp.notes[0].text = 'kolega psal dál';
        at.pushData(cp);
      }
      server.set(pid, Y.encodeStateAsUpdate(at.doc));
      const [client, clock] = [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(w.updates[2]))][0] ?? [...Y.parseUpdateMeta(w.updates[2]).to][0];
      await putDoc({ key: `ysent:u1:${pid}`, info: { [client]: Math.max(clock, [...Y.parseUpdateMeta(w.updates[2]).to][0][1]) } });
      connectivity.report(true);
      eq(`#742 the words were sent, the copy is behind${more ? ', a colleague wrote on' : ''}: once, no copy`, await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] }, 'owner', 0), [true, T[2], T[2], 0]);
      eq('#742 … nothing sent again', [await outbox(pid), local.notes[0].text], [0, more ? 'kolega psal dál' : 'poznámka kolegy']);
      await ctrl.leave();
    }
    {
      // The file as loaded was the shared copy: never replayed before the server's content (the words would be twice).
      const pid = 'pQ7';
      const w = await written(pid, U, C);
      eq('#742 … the file changed, the shared copy as last synchronised: not written twice', await open742(pid, w, w.states[1], { synced: B0(), wrote: w.states[1] }), [true, U[1], U[1], 0]);
      await ctrl.leave();
    }
    {
      // The server doesn't answer: the project stays as the file has it, no copy; tried again by itself.
      const pid = 'pQ8';
      const w = await written(pid, U, C);
      const no = Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
      no.catch(() => undefined);
      ftGate.set(pid, no);
      eq('#742 … the server not answering: the file stays open whole, no copy', await open742(pid, w, w.states[1], { synced: B0(), wrote: w.states[1] }), [false, U[1], U[1], 0]);
      eq('#742 … the edits wait', [await outbox(pid), (ctrl as unknown as { ownWaits(p: string): boolean }).ownWaits(pid)], [w.updates.length, true]);
      ftGate.delete(pid);
      connectivity.report(true);
      eq('#742 … opened again once it answers', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, U[1], 0]);
      await ctrl.leave();
    }
    for (const mid of [true, false]) {
      // … the file saved while it was written on: still no copy the next time. A file from elsewhere: no copy before
      // the server answers; one that cannot be kept leaves the device's copy where it is.
      const pid = `pQ10${mid}`;
      const w = await written(pid, U, C);
      const other = withBlock(B0(), 'o9', 'Odjinud.');
      const file = mid ? w.states[0] : other;
      const no = Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
      no.catch(() => undefined);
      ftGate.set(pid, no);
      connectivity.report(true);
      eq(`#742 the server not answering, ${mid ? 'the file saved meanwhile' : 'a file from elsewhere'}: stays open, no copy`, await open742(pid, w, file, { synced: B0(), wrote: w.states[0] }), [false, file.blocks[1].text, file.blocks[1].text, 0]);
      ftGate.delete(pid);
      connectivity.report(true);
      conflictOk = mid;
      const ok = await ctrl.openCloud(pid, true);
      conflictOk = true;
      if (mid) eq('#742 … shown whole once it answers, no copy', [ok, local.blocks[1].text, conflictCopies.length], [true, U[1], 0]);
      else eq('#742 … its copy could not be kept: not opened, the shared copy stays in the device', [ok, local.blocks.some((b) => b.id === 'o9'), !!(await getDoc(`y:u1:${pid}`))?.state], [false, true, true]);
      await ctrl.leave();
    }
    {
      // Typed on while the file was being written: the shared copy is ahead of it.
      const pid = 'pQ11';
      const w = await written(pid, T);
      connectivity.report(true);
      await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] });
      const type = (text: string) => {
        editorBlocks = clone(editorBlocks);
        editorBlocks[1].text = text;
        local.blocks = editorBlocks;
        ctrl.changed();
      };
      type('Uloženo.');
      const held = (ctrl as unknown as { heldState(): string | null }).heldState();
      eq('#742 the store can ask how far the project goes', [typeof held, typeof heldNow.of], ['string', 'function']);
      const saved = clone(local);
      type('Uloženo. A dál.');
      ctrl.localEdit();
      await ctrl.synced();
      await ctrl.leave();
      const { recordWrote } = await import('../src/store');
      await recordWrote(fileLoc!, JSON.stringify(saved), held);
      local = normalizeProject(saved);
      editorBlocks = clone(local.blocks);
      ctrl.noteLoaded(local);
      conflictCopies.length = 0;
      eq('#742 … opened again with that file: what was typed on is shown, no copy', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, 'Uloženo. A dál.', 0]);
      await ctrl.leave();
    }
    {
      const pid = 'pQ17';
      const w = await written(pid, T);
      connectivity.report(true);
      await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] });
      const typed = (text: string) => {
        editorBlocks = clone(editorBlocks);
        editorBlocks[1].text = text;
        local.blocks = editorBlocks;
      };
      const priv742 = ctrl as unknown as { heldState(): string | null; session: { held(): string | null; peek(p: Project): Project } };
      // Shown without a word to the shared copy (a merge with the file): it goes there before it is said to be there.
      typed('Sloučeno se souborem.');
      priv742.heldState();
      eq('#742 what a merge brought in is in the shared copy before the file is said to be', priv742.session.peek(local).blocks[1].text, 'Sloučeno se souborem.');
      // The file is told to hold what it does – not what is written while that is being stored.
      const before = priv742.session.held();
      ctrl.noteFile(fileLoc!, JSON.stringify(local));
      await Promise.resolve();
      await Promise.resolve();
      typed('Sloučeno se souborem. Dál.');
      ctrl.localEdit();
      const after = priv742.session.held();
      await ctrl.synced();
      eq('#742 … the file goes as far as when it was taken', [((await getDoc(`wrote:${fileLoc}`))?.info as { held?: string })?.held === before, before === after], [true, false]);
      // Marks moved with the text of an edit (#790): sent right after it, not 150 ms later.
      const place = () => priv742.session.peek(local).meta.title;
      const title0 = local.meta.title;
      local.meta = { ...local.meta, title: 'Přesunuto' };
      ctrl.changed();
      ctrl.sendSoon();
      const at0 = place();
      await new Promise((r) => setTimeout(r, 20));
      eq('#790 what goes with the text just sent is sent right after the edit', [at0 === title0, place()], [true, 'Přesunuto']);
      // The place of a mark whose text was edited before it (#805): after a pause in writing, not with every letter.
      {
        let open = false;
        let sent = 0;
        let doubt = false;
        const told: boolean[] = [];
        const h = host as unknown as { places?: { hold(k: string): boolean; release(all: boolean): boolean; sent(): void } };
        h.places = { hold: () => !open, release: (all) => (told.push(all), (open = all || !doubt)), sent: () => ((open = false), sent++) };
        const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const note = { id: 'n805', blockId: local.blocks[1].id, start: 12, end: 20, quote: 'souborem', tag: 't805', text: 'Ověřit', author: 'Eva', created: '', draft: '', resolved: false, replies: [] };
        const put = (start: number) => (local.notes = [...local.notes.filter((n) => n.id !== 'n805'), { ...note, start, end: start + 8 }]);
        const there = () => priv742.session.peek(local).notes.find((n) => n.id === 'n805')?.start;
        put(12);
        ctrl.changed();
        ctrl.sendSoon();
        await pause(20);
        eq('#805 a new note is sent at once', there(), 12);
        for (let i = 1; i <= 4; i++) {
          put(12 + i);
          ctrl.changed();
          ctrl.placesMoved();
          await pause(400);
        }
        eq('#805 writing on: the place of the note waits', [there(), sent], [12, 0]);
        // Saved meanwhile: the file is the shared project all the same.
        ctrl.noteFile(fileLoc!, JSON.stringify(local));
        await ctrl.synced();
        eq('#805 … saved meanwhile: the file is known as synchronised', (await getDoc(`synced:${pid}`))?.content === wp(normalizeProject(clone(local))), true);
        await pause(1500);
        eq('#805 … written once after a pause', [there(), sent, told], [16, 1, [false]]);
        // One that waits for a collaborator: asked about again, written at the latest on closing.
        doubt = true;
        put(17);
        ctrl.changed();
        ctrl.placesMoved();
        await pause(1700);
        eq('#805 a place a collaborator may write: not written yet', [there(), sent], [16, 2]);
        ctrl.sendNow();
        eq('#805 … written when the window closes', [there(), sent, told], [17, 3, [false, false, true]]);
        await pause(1700);
        eq('#805 … and nothing more after that', sent, 3);
        // The one who wrote is gone before their places were written (#817): looked at from time to time, sent only then.
        {
          const looks: (() => void)[] = [];
          const real = window.setTimeout;
          window.setTimeout = ((f: () => void, ms?: number, ...rest: unknown[]) => (ms === PLACES_LOOK_MS && String(f).includes('lateTimer') ? looks.push(f) + 1e9 : (real as (...a: unknown[]) => number)(f, ms, ...rest))) as typeof window.setTimeout;
          let waits = false;
          let take = false;
          const asked: unknown[] = [];
          Object.assign(h.places, { waits: () => waits, takeOver: (peers: string[], me: string) => (asked.push([peers, me === clientId]), take) });
          doubt = false;
          h.places.hold = (k) => !open && k === 'notes/n805';
          const s = priv742.session as unknown as { engine: InstanceType<typeof SyncEngine>; lastStatus: string; peers: unknown[] };
          const colleague = new Y.Doc();
          const write = async (from?: string) => {
            Y.applyUpdate(colleague, Y.encodeStateAsUpdate(s.engine.doc));
            const sv = Y.encodeStateVector(colleague);
            const at = colleague.getMap('f');
            at.set('t817', String(Math.random()));
            ftH.get(pid)!.update(Y.encodeStateAsUpdate(colleague, sv), from);
            await pause(60);
          };
          const look = () => looks.shift()?.();
          await write('okno-2');
          eq('#817 whose change is shown; nothing waited for: nothing is looked at', [[...ctrl.senders], looks.length], [['okno-2'], 0]);
          waits = true;
          await write('okno-3');
          await write();
          eq('#817 places waited for: one look is planned', [[...ctrl.senders], looks.length, asked.length], [[''], 1, 0]);
          put(18);
          s.peers = [{ id: 'okno-9' }];
          const before = sent;
          look();
          eq('#817 … asked with who is connected; not yet: nothing written, looked again', [asked, sent - before, there(), looks.length], [[[['okno-9'], true]], 0, 17, 1]);
          take = true;
          s.lastStatus = 'offline';
          look();
          s.lastStatus = 'error';
          look();
          eq('#817 … not while the server does not answer', [asked.length, sent - before], [1, 0]);
          s.lastStatus = 'online';
          const c = ctrl as unknown as { remoteReadError: string | null };
          c.remoteReadError = 'x';
          look();
          c.remoteReadError = null;
          eq('#817 … nor while the others’ changes cannot be read', [asked.length, sent - before], [1, 0]);
          look();
          eq('#817 … then they are written', [asked.length, sent - before, there()], [2, 1, 18]);
          waits = false;
          look();
          eq('#817 … nothing waited for any more: no more looks', looks.length, 0);
          s.peers = [];
          window.setTimeout = real;
        }
        delete h.places;
      }
      // Closing: written in that very step.
      const left = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(`aidraft.ytail:u1:${pid}:`)).length;
      const none = left();
      typed('Zavírám.');
      ctrl.changed();
      ctrl.sendNow();
      eq('#742 closing: what is typed is written in the device at once', [none, left()], [0, 1]);
      await ctrl.leave();
    }
    {
      // The words were sent, the copy is behind, the server not answering: what is typed on meanwhile stays, once.
      const pid = 'pQ18';
      const w = await written(pid, T);
      const at = new SyncEngine();
      Y.applyUpdate(at.doc, w.seed);
      for (const u of w.updates) Y.applyUpdate(at.doc, u);
      server.set(pid, Y.encodeStateAsUpdate(at.doc));
      const [client, clock] = [...Y.parseUpdateMeta(w.updates[2]).to][0];
      await putDoc({ key: `ysent:u1:${pid}`, info: { [client]: clock } });
      const no = Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
      no.catch(() => undefined);
      ftGate.set(pid, no);
      connectivity.report(true);
      eq('#742 the words were sent, the server not answering: the file stays open', await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] }, 'owner', 0), [false, T[2], T[2], 0]);
      editorBlocks = clone(editorBlocks);
      editorBlocks[1].text = `${T[2]} A dál.`;
      local.blocks = editorBlocks;
      // Saved and loaded again, still no answer: not put into the copy, the words sent would be there twice.
      const held = heldNow.of && (ctrl as unknown as { heldState(): string | null }).heldState();
      await putDoc({ key: `wrote:${fileLoc}`, content: wp(local), version: fileLoc!, info: { held } });
      eq('#742 … how far it goes, and that it was typed on, is kept with it', [held, await deviceHas('u1', pid, held)], [`${w.held[2]}+`, false]);
      local = normalizeProject(clone(local));
      ctrl.noteLoaded(local);
      eq('#742 … typed on, saved and opened again, still no answer: waits', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length, await outbox(pid)], [false, `${T[2]} A dál.`, 0, 0]);
      ftGate.delete(pid);
      connectivity.report(true);
      eq('#742 … typed on meanwhile: whole once it answers, no copy', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, `${T[2]} A dál.`, 0]);
      await ctrl.leave();
    }
    {
      // Sent, the copy behind, and how far the file goes isn't known: nothing is put in or copied before the server answers.
      const pid = 'pQ24';
      const w = await written(pid, T);
      const at = new SyncEngine();
      Y.applyUpdate(at.doc, w.seed);
      for (const u of w.updates) Y.applyUpdate(at.doc, u);
      server.set(pid, Y.encodeStateAsUpdate(at.doc));
      const [client, clock] = [...Y.parseUpdateMeta(w.updates[2]).to][0];
      await putDoc({ key: `ysent:u1:${pid}`, info: { [client]: clock } });
      const no = Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
      no.catch(() => undefined);
      ftGate.set(pid, no);
      connectivity.report(true);
      eq('#742 the words were sent, how far the file goes not known: waits for the server', [await open742(pid, w, w.states[2], { synced: B0(), wrote: clone(w.states[2]) }, 'owner', 0), await outbox(pid)], [[false, T[2], T[2], 0], 0]);
      ftGate.delete(pid);
      connectivity.report(true);
      eq('#742 … once it answers: once, no copy', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, T[2], 0]);
      await ctrl.leave();
    }
    {
      // The last words were lost, a colleague deleted some of the ones before: never put back.
      const pid = 'pQ19';
      const w = await written(pid, T);
      const at = new SyncEngine();
      Y.applyUpdate(at.doc, w.seed);
      for (const u of w.updates.slice(0, 2)) Y.applyUpdate(at.doc, u);
      const text = at.doc.getArray<Y.Map<unknown>>('blocks').get(1).get('text') as Y.Text;
      text.delete(0, 5);
      server.set(pid, Y.encodeStateAsUpdate(at.doc));
      const [client, clock] = [...Y.parseUpdateMeta(w.updates[1]).to][0];
      await putDoc({ key: `ysent:u1:${pid}`, info: { [client]: clock } });
      connectivity.report(true);
      eq('#742 a colleague deleted in it meanwhile: not put back, the own version kept as a copy', await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] }, 'owner', 0), [true, T[1].slice(5), T[1].slice(5), 1]);
      await ctrl.leave();
    }
    {
      // Typed into a restored backup before the shared copy was shown: never written over without a copy.
      const pid = 'pQ21';
      const w = await written(pid, T);
      connectivity.report(false);
      await setup(pid, B0(), B0(), { synced: B0(), wrote: B0() });
      await putDoc({ key: `y:u1:${pid}`, state: w.seed });
      for (const payload of w.updates) await db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: Date.now(), attempts: 0, uid: 'u1' });
      const older = normalizeProject({ ...clone(w.states[1]), share: { pid, owner: 'u1' } });
      noteHeld(older, w.held[1]);
      local = older;
      ctrl.noteLoaded(local);
      editorBlocks = clone(local.blocks);
      editorBlocks[1].text = 'Dopsáno do zálohy.';
      local.blocks = editorBlocks;
      eq('#742 typed into an older backup before the shared copy was shown: kept as a copy', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, T[2], 1]);
      await ctrl.leave();
    }
    {
      // Quite offline: why the shared project waits is said. A colleague's project: shown, and what isn't there yet said.
      const pid = 'pQ22';
      const w = await written(pid, U, C);
      const net = connectivity as unknown as { browserOnline: boolean };
      net.browserOnline = false;
      const said: string[] = [];
      const host742 = (ctrl as unknown as { host: { say?: (t: string, k?: string) => void } }).host;
      const say = host742.say;
      host742.say = (t) => void said.push(t);
      const own = await open742(pid, w, w.states[1], { synced: B0(), wrote: w.states[1] });
      eq('#742 offline, the edits follow up on what isn\'t here: the file stays, said why', [own, alerts.some((a) => a.includes('v tomto zařízení ještě není'))], [[false, U[1], U[1], 0], true]);
      await ctrl.leave();
      const theirs = await open742('pQ23', await written('pQ23', U, C), B0(), {}, 'editor');
      eq('#742 … a colleague\'s: shown without them, said', [theirs[0], said.filter((t) => t.includes('ukáže až po připojení')).length], [true, 1]);
      net.browserOnline = true;
      host742.say = say;
      await ctrl.leave();
    }
    {
      // Deleted last, and that didn't get into the queue: it stays deleted.
      const pid = 'pQ20';
      const w = await written(pid, [T[2], 'Jana čeká.']);
      connectivity.report(false);
      eq('#742 the last deletion never got into the queue: stays deleted, no copy', await open742(pid, w, w.states[1], { synced: B0(), wrote: w.states[1] }, 'owner', 1), [true, 'Jana čeká.', 'Jana čeká.', 0]);
      await ctrl.leave();
    }
    {
      // A newer app writes the shared project (#140): only shown, the own edits that wait with it; no copy, nothing sent.
      const { APP_LEVEL } = await import('../src/caps');
      const pid = 'pQ12';
      const newer = B0();
      newer.rev = { updatedAt: 1, version: 1, rw: APP_LEVEL + 1 };
      const w = await written(pid, T, '', newer);
      connectivity.report(false);
      eq('#742 a newer app writes it: shown whole, no copy', await open742(pid, w, w.states[2], { synced: B0(), wrote: w.states[2] }), [true, T[2], T[2], 0]);
      eq('#742 … read-only, the edits wait', [readOnly, await outbox(pid)], [true, w.updates.length]);
      await ctrl.leave();
    }
    {
      // No copy in the device at all.
      const pid = 'pQ9';
      const w = await written(pid, T);
      await setup(pid, B0(), w.states[2], { synced: B0(), wrote: w.states[2] });
      await deleteDocs(`y:u1:${pid}`);
      for (const payload of w.updates) await db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: Date.now(), attempts: 0, uid: 'u1' });
      eq('#742 no copy in the device: the edits that wait count too', [await ctrl.openCloud(pid, true), local.blocks[1].text, conflictCopies.length], [true, T[2], 0]);
      await ctrl.leave();
    }
    connectivity.report(false);
  }
}

// ------------------------------------------------------------------ R60: sharing ended (issue #60)
// A guest's unsent edits (local copy y:<pid> and queued updates) are kept as gone:<pid> and shown as an
// unsaved project; a denied read (link switched off) or a lost connection never forgets anything.
{
  // full = the queued update holds the whole document (e.g. `missing` against an empty server), else the edit only.
  const guestEdit = async (pid: string, withCopy: boolean, text: string, full = false) => {
    const S = seeded(sharedProject());
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    const mine = new SyncEngine();
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(S.doc));
    const mp = mine.read(sharedProject());
    const sv = Y.encodeStateVector(mine.doc);
    mp.notes[0].text = text;
    mine.pushData(mp);
    if (withCopy) await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(mine.doc) });
    await db.sync_queue.add({ kind: 'yjs', key: pid, payload: full ? Y.encodeStateAsUpdate(mine.doc) : Y.encodeStateAsUpdate(mine.doc, sv), timestamp: Date.now(), attempts: 0, uid: 'u1' });
    await cacheShare(pid, 'editor');
  };
  const failStart = (pid: string, e: Error) => {
    const p = Promise.reject(e);
    p.catch(() => undefined);
    ftGate.set(pid, p);
  };
  const goneRow = async (pid: string) => {
    const row = await getDoc(`gone:u1:${pid}`);
    if (!row?.state) return null;
    const d = new Y.Doc();
    Y.applyUpdate(d, row.state as Uint8Array);
    const out = dump(d);
    d.destroy();
    return out;
  };
  const until = async (c: () => boolean | Promise<boolean>, ms = 3_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await c()) return true;
      await wait(10);
    }
    return false;
  };

  // R60a. Opening (no local copy, the edit only queued): the project no longer exists -> kept and opened.
  {
    const pid = 'pR60a';
    await guestEdit(pid, false, 'neodeslaná úprava A', true);
    failStart(pid, new SharedGoneError());
    alerts.length = 0;
    keptUnsaved.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid);
    await until(() => alerts.some((a) => a.includes('skončilo')));
    eq('R60a: kept as gone:<pid> with the queued edit', (await goneRow(pid))?.includes('neodeslaná úprava A'), true);
    eq('R60a: opened as an unsaved project (loaded, not in place)', [keptUnsaved.length, keptUnsaved[0]?.replace, keptUnsaved[0]?.text.includes('neodeslaná úprava A'), JSON.stringify(local).includes('neodeslaná úprava A')], [1, false, true, true]);
    eq('#584: what was kept is the account’s only', ctrl.copyOwner, fileLoc ? null : 'u1');
    eq('R60a: queue, local copy and share info forgotten', [await outbox(pid), await stored(pid), !!(await getDoc(`share:u1:${pid}`))], [0, null, false]);
    eq('R60a: the user is told', alerts.some((a) => a.includes('neuložený projekt')), true);
    // Opened again (link from somewhere): what was kept is opened again – idempotent.
    keptUnsaved.length = 0;
    alerts.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    await cacheShare(pid, 'editor');
    await ctrl.openCloud(pid);
    await until(() => alerts.some((a) => a.includes('skončilo')));
    eq('R60a: opened again -> the kept version is shown again', [keptUnsaved.length, keptUnsaved[0]?.text.includes('neodeslaná úprava A')], [1, true]);
    ftGate.delete(pid);
    connectivity.report(false);
  }

  // R60b. Shown from the local copy, then the session learns the project is gone -> kept in place.
  {
    const pid = 'pR60b';
    await guestEdit(pid, true, 'neodeslaná úprava B');
    failStart(pid, new SharedGoneError());
    alerts.length = 0;
    keptUnsaved.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid);
    await until(() => alerts.some((a) => a.includes('skončilo')));
    eq('R60b: kept as gone:<pid>', (await goneRow(pid))?.includes('neodeslaná úprava B'), true);
    eq('R60b: the open project keeps the edit, unsaved (in place)', [keptUnsaved.length, keptUnsaved[0]?.replace, JSON.stringify(local).includes('neodeslaná úprava B'), priv.session === null], [1, true, true, true]);
    eq('R60b: queue and local copy forgotten', [await outbox(pid), await stored(pid)], [0, null]);
    ftGate.delete(pid);
    connectivity.report(false);
  }

  // R60c. No access now (link switched off) / connection lost: nothing forgotten, nothing replaced.
  for (const [name, err] of [['no access', new NoAccessError()], ['network', new Error('Failed to get document because the client is offline.')]] as const) {
    for (const withCopy of [true, false]) {
      const pid = `pR60c${name === 'network' ? 'n' : 'a'}${withCopy ? 1 : 0}`;
      await guestEdit(pid, withCopy, 'neodeslaná úprava C');
      failStart(pid, err);
      alerts.length = 0;
      keptUnsaved.length = 0;
      showOtherProject();
      ctrl.noteLoaded(local);
      connectivity.report(true);
      await ctrl.openCloud(pid);
      await wait(150);
      eq(`R60c (${name}, ${withCopy ? 'local copy' : 'queue only'}): queue, copy and share info kept, nothing rescued`, [await outbox(pid), (await stored(pid))?.includes('neodeslaná úprava C') === true, !!(await getDoc(`share:u1:${pid}`)), await goneRow(pid), keptUnsaved.length], [1, withCopy, true, null, 0]);
      await ctrl.leave();
      ftGate.delete(pid);
      connectivity.report(false);
    }
  }

  // R60e. Another project opened while the guest's version is being kept: never replaced (D-033).
  {
    const pid = 'pR60e';
    await guestEdit(pid, true, 'neodeslaná úprava E');
    let fail!: (e: Error) => void;
    const p = new Promise<void>((_, rej) => (fail = rej));
    p.catch(() => undefined);
    ftGate.set(pid, p);
    alerts.length = 0;
    keptUnsaved.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid); // shown from the local copy, connecting in the background
    const g = pauseShareInfo(pid); // sharedGone reads the cached title
    fail(new SharedGoneError());
    await wait(40);
    showOtherProject();
    ctrl.noteLoaded(local); // the user opened another project meanwhile
    g.open();
    await until(() => alerts.some((a) => a.includes('skončilo')));
    eq('R60e: another project opened meanwhile – not replaced, kept as gone:, user told', [keptUnsaved.length, local.meta.title, (await goneRow(pid))?.includes('neodeslaná úprava E'), alerts.some((a) => a.includes('zůstala uložená'))], [0, 'Můj jiný projekt', true, true]);
    ftGate.delete(pid);
    connectivity.report(false);
  }

  // R60h. The open project is never replaced when the session learns the project is gone: what was
  // typed after the last write to the shared document stays (G4 C4).
  {
    const pid = 'pR60h';
    await guestEdit(pid, true, 'neodeslaná úprava H');
    let fail!: (e: Error) => void;
    const p = new Promise<void>((_, rej) => (fail = rej));
    p.catch(() => undefined);
    ftGate.set(pid, p);
    alerts.length = 0;
    keptUnsaved.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid);
    const g = pauseShareInfo(pid); // sharedGone reads the cached title – after leave()
    fail(new SharedGoneError());
    await wait(40);
    // Typed after the session ended (editable again), while the version is being kept: not in the document.
    local.blocks = [...local.blocks, B('h9', 'action', 'Píšu dál, ještě neodesláno.')];
    g.open();
    await until(() => alerts.some((a) => a.includes('skončilo')));
    eq('R60h: kept open as it is – the newest typing stays', [keptUnsaved.length, keptUnsaved[0]?.replace, keptUnsaved[0]?.text.includes('Píšu dál'), local.blocks.some((b) => b.id === 'h9')], [1, true, true, true]);
    ftGate.delete(pid);
    connectivity.report(false);
  }

  // R60f. Keeping the guest's version fails (storage): nothing is forgotten.
  {
    const pid = 'pR60f';
    await guestEdit(pid, true, 'neodeslaná úprava F');
    failStart(pid, new SharedGoneError());
    const docs = db.docs as unknown as { put: (r: { key: string }) => unknown };
    const orig = docs.put;
    docs.put = function (this: unknown, r: { key: string }) {
      return r.key.startsWith('gone:') ? Promise.reject(new Error('QuotaExceededError')) : orig.call(this, r);
    };
    alerts.length = 0;
    keptUnsaved.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid);
    await until(() => alerts.some((a) => a.includes('nepodařilo zachránit')));
    docs.put = orig;
    eq('R60f: … said without claiming there are unsent edits (#819)', alerts.some((a) => a.includes('Případné neodeslané úpravy se nepodařilo zachránit')), true);
    eq('R60f: keeping failed – queue, copy and share info kept', [await outbox(pid), (await stored(pid))?.includes('neodeslaná úprava F'), !!(await getDoc(`share:u1:${pid}`)), await goneRow(pid)], [1, true, true, null]);
    await ctrl.leave();
    ftGate.delete(pid);
    connectivity.report(false);
  }

  // R60g. The owner's project is gone: forgotten, the file is detached – nothing kept as gone:.
  {
    const pid = 'pR60g';
    await seedShared(pid, 'owner');
    local = ownerFile(pid);
    editorBlocks = clone(local.blocks);
    ctrl.noteLoaded(local);
    failStart(pid, new SharedGoneError());
    const shares: unknown[] = [];
    const h = host as unknown as { setShare: (sh: unknown) => void };
    const origSetShare = h.setShare;
    h.setShare = (sh: unknown) => void shares.push(sh);
    keptUnsaved.length = 0;
    connectivity.report(true);
    await ctrl.openCloud(pid, true);
    await until(async () => shares.length > 0);
    h.setShare = origSetShare;
    eq('R60g: owner – forgotten, share removed, nothing kept', [shares, await stored(pid), !!(await getDoc(`share:u1:${pid}`)), await goneRow(pid), keptUnsaved.length], [[null], null, false, null, 0]);
    ftGate.delete(pid);
    connectivity.report(false);
  }

  // R60i. The project is reachable again (link on again): the kept version goes back into it, is sent
  // with what the server is missing and then removed – automatically (decision 2026-12-01).
  {
    const pid = 'pR60i';
    const S = seeded(sharedProject());
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    const mine = new SyncEngine();
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(S.doc));
    const mp = mine.read(sharedProject());
    mp.notes[0].text = 'zachráněná úprava I';
    mine.pushData(mp);
    await putDoc({ key: `gone:u1:${pid}`, state: Y.encodeStateAsUpdate(mine.doc), info: { title: 'Sdílený film', at: 1 } });
    await cacheShare(pid, 'editor');
    alerts.length = 0;
    sent.delete(pid);
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    eq('R60i: opened', await ctrl.openCloud(pid), true);
    await until(async () => !(await getDoc(`gone:u1:${pid}`)) && (sent.get(pid) ?? 0) > 0);
    eq('R60i: the kept edit is shown, sent, the kept version removed, user told', [JSON.stringify(local).includes('zachráněná úprava I'), (sent.get(pid) ?? 0) > 0, !!(await getDoc(`gone:u1:${pid}`)), alerts.some((a) => a.includes('vrátily do projektu'))], [true, true, false, true]);
    await ctrl.leave();
    connectivity.report(false);
  }

  // R60j. A viewer never takes a kept version back (it could not be sent): it stays kept.
  {
    const pid = 'pR60j';
    const S = seeded(sharedProject());
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
    await putDoc({ key: `gone:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc), info: { title: 'Sdílený film', at: 1 } });
    await cacheShare(pid, 'viewer');
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid);
    await wait(150);
    eq('R60j: viewer – the kept version stays', !!(await getDoc(`gone:u1:${pid}`)), true);
    await ctrl.leave();
    connectivity.report(false);
  }

  // R60k. Hub: the account's kept versions are listed, opened as a project and discarded – only the one shown.
  {
    const S = seeded(sharedProject());
    await putDoc({ key: 'gone:u1:pR60k', state: Y.encodeStateAsUpdate(S.doc), info: { title: 'Zachráněný film', at: 1 } });
    await putDoc({ key: 'gone:u2:pR60k2', state: Y.encodeStateAsUpdate(S.doc), info: { title: 'Cizí', at: 1 } });
    const list = await ctrl.listRescued();
    eq("R60k: the account's kept versions listed, never another account's", [list.some((r) => r.pid === 'pR60k' && r.title === 'Zachráněný film'), list.some((r) => r.pid === 'pR60k2')], [true, false]);
    const r = await ctrl.rescuedProject('pR60k');
    eq('R60k: opened as a project with its content', [r?.title, r?.project.blocks.some((b) => b.text === 'Jana čeká na vlak.')], ['Zachráněný film', true]);
    eq("R60k: another account's kept version never opens", await ctrl.rescuedProject('pR60k2'), null);
    const at = list.find((x) => x.pid === 'pR60k')!.at;
    eq('R60k: changed since shown – not discarded', [await ctrl.discardRescued('pR60k', at - 1), !!(await getDoc('gone:u1:pR60k'))], [false, true]);
    eq('R60k: discarded', [await ctrl.discardRescued('pR60k', at), !!(await getDoc('gone:u1:pR60k'))], [true, false]);
    eq("R60k: another account's kept version can't be discarded", [await ctrl.discardRescued('pR60k2', 0), !!(await getDoc('gone:u2:pR60k2'))], [false, true]);
  }

  // R6x. The owner made this editor a viewer while it was offline: the session is reopened read-only,
  // the cached role follows, the user is told; the unsent edit stays queued.
  {
    const pid = 'pRole6';
    await guestEdit(pid, true, 'offline úprava role');
    ftRole.set(pid, 'viewer');
    alerts.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    await ctrl.openCloud(pid);
    await until(() => readOnly && (priv.info as { role?: string } | null)?.role === 'viewer');
    eq('R6x: nothing sent under the old role', sent.get(pid) ?? 0, 0);
    eq('R6x: reopened read-only with the new role, cached role updated, user told, edit kept', [readOnly, (priv.info as { role?: string } | null)?.role, ((await getDoc(`share:u1:${pid}`))?.info as { role?: string })?.role, alerts.some((a) => a.includes('jen čtení')), await outbox(pid)], [true, 'viewer', 'viewer', true, 1]);
    eq('R6x: … and that the edits wait (#819)', alerts.filter((a) => a.includes('jen čtení')), ['Vlastník vám u tohoto projektu nechal jen čtení. Vaše neodeslané úpravy počkají, až vám úpravy znovu povolí.']);
    ftRole.delete(pid);
    await ctrl.leave();
    connectivity.report(false);
  }

  // R6v. The same with nothing unsent (#819): no word about unsent edits; not known, or only what a closed window left: „případné“.
  for (const how of ['none', 'unread', 'tail', 'other']) {
    const known = how === 'none' || how === 'other';
    const pid = `pRole819${how}`;
    const S = seeded(sharedProject());
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
    await cacheShare(pid, 'editor');
    ftRole.set(pid, 'viewer');
    alerts.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    const c = ctrl as unknown as { queuedFor?: unknown };
    if (how === 'unread') c.queuedFor = () => Promise.reject(new Error('test'));
    if (how === 'tail') {
      const { putTail, tailKey } = await import('../src/cloud/tails');
      const e = new SyncEngine();
      Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(S.doc));
      const sv = Y.encodeStateVector(e.doc);
      const mp = e.read(sharedProject());
      mp.notes[0].text = 'poslední slova zavřeného okna';
      e.pushData(mp);
      putTail({ key: tailKey('u1', pid, 'w'), state: Y.encodeStateAsUpdate(e.doc, sv), bases: [], at: Date.now(), unqueued: true } as never);
    }
    let go: () => void = () => undefined;
    let asked = 0;
    const slow = new Promise<number>((r) => (go = () => r(0)));
    if (how === 'other') c.queuedFor = () => (++asked > 1 ? slow : Promise.resolve(0)); // (the first opening goes on)
    await ctrl.openCloud(pid);
    if (how === 'other') {
      await until(() => asked > 1 && readOnly);
      await ctrl.leave();
      showOtherProject();
      ctrl.noteLoaded(local);
      readOnly = true;
      go();
    }
    const told = () => alerts.filter((a) => a.includes('jen čtení'));
    await until(() => readOnly && told().length > 0);
    if (how === 'other') eq('R6v: another project opened meanwhile – this one is named', [told().length, /^Vlastník vám u projektu „.*Sdílený film.*“ nechal jen čtení\.$/.test(told()[0] ?? '')], [1, true]);
    else eq(`R6v: ${how} – ${known ? 'not a word about unsent edits' : '„případné“'}`, told(), [`Vlastník vám u tohoto projektu nechal jen čtení.${known ? '' : ' Případné neodeslané úpravy počkají, až vám úpravy znovu povolí.'}`]);
    delete c.queuedFor;
    ftRole.delete(pid);
    await ctrl.leave();
    connectivity.report(false);
  }

  // R6y. A viewer made an editor: reopened editable, the cached role follows, the user told. Read-only
  // while it reopens (G4 C4) – nothing typed in between is lost.
  {
    const pid = 'pRole7';
    const S = seeded(sharedProject());
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
    await cacheShare(pid, 'viewer');
    ftRole.set(pid, 'editor');
    alerts.length = 0;
    showOtherProject();
    ctrl.noteLoaded(local);
    connectivity.report(true);
    const ro: boolean[] = [];
    const h = host as unknown as { setReadOnly: (r: boolean) => void };
    const origRO = h.setReadOnly;
    h.setReadOnly = (r: boolean) => {
      ro.push(r);
      origRO(r);
    };
    await ctrl.openCloud(pid);
    await until(() => !readOnly && (priv.info as { role?: string } | null)?.role === 'editor');
    h.setReadOnly = origRO;
    const firstEditable = ro.indexOf(false);
    eq('R6y: reopened editable as editor, cached role updated, user told', [readOnly, (priv.info as { role?: string } | null)?.role, ((await getDoc(`share:u1:${pid}`))?.info as { role?: string })?.role, alerts.some((a) => a.includes('změnil oprávnění'))], [false, 'editor', 'editor', true]);
    eq('R6y: never editable before the reopened session shows its content', firstEditable === ro.length - 1 || ro.slice(firstEditable).every((x) => !x), true);
    ftRole.delete(pid);
    await ctrl.leave();
    connectivity.report(false);
  }

  // #775. Another project opened while „Ukončit sdílení?“ is asked: its answer is not about that one.
  {
    const pid = 'p775';
    const { anotherProject } = await import('../src/projectturn');
    const { OTHER_PROJECT } = await import('../src/askdelete');
    const c = ctrl as unknown as { stopSharing(): Promise<void>; endSharing(pid: string): Promise<void> };
    const ends: string[] = [];
    const orig = c.endSharing;
    c.endSharing = async (x) => void ends.push(x);
    for (const other of [true, false]) {
      priv.info = { pid, title: 'Sdílený film', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' };
      (globalThis as unknown as { confirm: () => boolean }).confirm = () => (other && anotherProject(), true);
      alerts.length = 0;
      const h = host as unknown as { say?: (t: string) => void };
      const say = h.say;
      h.say = (t) => void alerts.push(t);
      await c.stopSharing();
      h.say = say;
      eq(`#775 end of sharing: ${other ? 'another project meanwhile – nothing ended, said' : 'the same project – ended'}`, [ends.splice(0), alerts.includes(OTHER_PROJECT)], [other ? [] : [pid], other]);
    }
    c.endSharing = orig;
    priv.info = null;
  }

  // R60d. Owner ends sharing, but deleting the live copy fails (offline / server): everything stays.
  {
    const pid = 'pR60d';
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(seeded(sharedProject()).doc) });
    await db.sync_queue.add({ kind: 'yjs', key: pid, payload: new Uint8Array([0, 0]), timestamp: Date.now(), attempts: 0, uid: 'u1' });
    const shares: unknown[] = [];
    const h = host as unknown as { setShare: (sh: unknown) => void };
    const origSetShare = h.setShare;
    h.setShare = (sh: unknown) => void shares.push(sh);
    (globalThis as unknown as { confirm: () => boolean }).confirm = () => true;
    const setInfo = () => (priv.info = { pid, title: 'Sdílený film', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' });
    for (const online of [false, true]) {
      setInfo();
      alerts.length = 0;
      connectivity.report(online);
      await (ctrl as unknown as { stopSharing(): Promise<void> }).stopSharing();
      await wait(50);
      eq(`R60d (${online ? 'delete fails' : 'offline'}): sharing kept – share, local copy and queue untouched, user told`, [shares.length, !!(await stored(pid)), await outbox(pid), alerts.length > 0], [0, true, 1, true]);
    }
    h.setShare = origSetShare;
    await ctrl.leave();
    connectivity.report(false);
    await CollabSession.forget(pid, 'u1');
  }
}

// R63. Cached share info / role is the account's (#63): another account's never lists or opens offline.
{
  connectivity.report(false);
  const pid = 'pR63';
  const S = seeded(sharedProject());
  const info = { id: pid, title: 'Projekt jiného účtu', owner: 'uX', ownerName: 'Jan', link: 'edit', updatedAt: 0 };
  await putDoc({ key: `share:u2:${pid}`, info: { info, role: 'owner' } });
  await putDoc({ key: `y:u2:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  const listed = await ctrl.listShared();
  eq("R63: another account's shared projects are not listed offline", listed.some((p) => p.id === pid), false);
  alerts.length = 0;
  showOtherProject();
  ctrl.noteLoaded(local);
  const ok = await ctrl.openCloud(pid);
  eq("R63: another account's cached role / copy never opens the project", [ok, priv.session === null, local.meta.title, alerts.some((a) => a.includes('není uložený') || a.includes('zatím v zařízení'))], [false, true, 'Můj jiný projekt', true]);
  eq("R63: the other account's rows untouched", [!!(await getDoc(`share:u2:${pid}`)), !!(await getDoc(`y:u2:${pid}`))], [true, true]);
}

// R63b. Rows of earlier versions (no account) are only the legacy owner's – listed and opened by it alone.
{
  connectivity.report(false);
  const inf = { id: 'pLegacy01', title: 'Starý sdílený', owner: 'u2', ownerName: 'Jan', link: 'edit', updatedAt: 0 };
  await putDoc({ key: 'share:pLegacy01', info: { info: inf, role: 'owner' } });
  await putDoc({ key: 'y:pLegacy01', state: Y.encodeStateAsUpdate(seeded(sharedProject()).doc) });
  const prevLegacy = localStorage.getItem('aidraft.cloud.legacyUid');
  localStorage.setItem('aidraft.cloud.legacyUid', 'uOther');
  eq("R63b: another account's earlier row not listed offline", (await ctrl.listShared()).some((p) => p.id === 'pLegacy01'), false);
  connectivity.report(true); // join fails (no Firebase here) like a lost connection -> the cache decides
  server.set('pLegacy01', Y.encodeStateAsUpdate(seeded(sharedProject()).doc));
  showOtherProject();
  ctrl.noteLoaded(local);
  eq("R63b: another account's earlier role never opens the project", [await ctrl.openCloud('pLegacy01'), priv.session === null], [false, true]);
  connectivity.report(false);
  localStorage.setItem('aidraft.cloud.legacyUid', 'u1');
  await putDoc({ key: 'share:u1:pLegacy01', info: { info: inf, role: 'editor' } });
  eq('R63b: legacy owner – listed once (own row + earlier row)', (await ctrl.listShared()).filter((p) => p.id === 'pLegacy01').length, 1);
  await deleteDocs('share:u1:pLegacy01');
  eq('R63b: legacy owner – the earlier row listed', (await ctrl.listShared()).some((p) => p.id === 'pLegacy01'), true);
  if (prevLegacy === null) localStorage.removeItem('aidraft.cloud.legacyUid');
  else localStorage.setItem('aidraft.cloud.legacyUid', prevLegacy);
  server.delete('pLegacy01');
}

// G4 F1. Another account signed in (here, in another window, or picked when signing in again): the
// previous account's session ends, an opening still running becomes stale (#63).
{
  const setUser = (u: unknown) => (ctrl as unknown as { setUser(u: unknown): void }).setUser(u);
  const A = { uid: 'u1', name: 'Eva', email: '', photo: null };
  await open('editor', project());
  (priv.info as { local: boolean }).local = false; // a cloud session (open() makes a local room)
  const { currentAccount } = await import('../src/local/db');
  const { syncQueue: sq } = await import('../src/local/syncqueue');
  const origAC = sq.accountChanged;
  let acN = 0;
  sq.accountChanged = function (this: typeof sq) {
    acN++;
    return origAC.call(this);
  };
  setUser({ ...A }); // the same account again: nothing ends
  eq('F1: the same account again – the session stays, no recount', [priv.session !== null, acN], [true, 0]);
  setUser({ uid: 'u9', name: 'Jiný', email: '', photo: null });
  eq('F1: another account – it is the current account, the queue recounted', [currentAccount(), acN], ['u9', 1]);
  sq.accountChanged = origAC;
  await wait(20);
  eq('F1: another account – the session of the previous one ended', priv.session === null, true);
  setUser(A);
  await wait(20);
  // An opening waiting for its share info while the account changes: never opened under either.
  const pid = 'pF1open';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'editor');
  await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  showOtherProject();
  ctrl.noteLoaded(local);
  const g = pauseShareInfo(pid);
  const opening = ctrl.openCloud(pid);
  await wait(20); // waiting for its share info
  setUser({ uid: 'u9', name: 'Jiný', email: '', photo: null });
  g.open();
  const ok = await opening;
  eq('F1: account changed during the opening – stale, nothing opened', [ok, priv.session === null, local.meta.title], [false, true, 'Můj jiný projekt']);
  setUser(A);
  await wait(20);
}

// #761. A colleague's project loaded again is the same project: what is written and not sent stays there. Another one is not.
{
  const locBefore = fileLoc;
  fileLoc = null;
  const pid = 'pG761';
  const seed = async (p: string) => {
    await cacheShare(p, 'editor');
    await putDoc({ key: `y:u1:${p}`, state: Y.encodeStateAsUpdate(seeded(sharedProject()).doc) });
  };
  await seed(pid);
  await switchTo(projectB());
  const said = async (f: () => Promise<unknown>) => {
    sameLoads.length = 0;
    await f();
    return [...sameLoads];
  };
  const before = ctrl.shows(pid);
  eq('#761 a colleague’s project opened: another project', [before, await said(() => ctrl.openCloud(pid)), ctrl.shows(pid)], [false, [false], true]);
  eq('#761 … opened again: the same one', await said(() => ctrl.openCloud(pid)), [true]);
  await ctrl.leaveForSwitch();
  eq('#761 … left for an opening that was refused, joined again by the app: the same one', [ctrl.shows(pid), await said(() => ctrl.reconnect())], [true, [true]]);
  const gone = ctrl as unknown as { sharedGone(pid: string, uid: string, own: boolean, title: string, showing: boolean, still: () => boolean): Promise<void> };
  await ctrl.leaveForSwitch();
  eq('#761 … its sharing ended meanwhile: the version kept here is of the same one', [await said(() => gone.sharedGone(pid, 'u1', false, '', false, () => true)), ctrl.shows(pid)], [[true], false]);
  // Loaded from its backup, then joined; another project loaded since
  await seed('pG761b');
  await switchTo(projectB());
  ctrl.restoredShared('pG761b');
  eq('#761 restored from its backup, then joined: the same one', await said(() => ctrl.reconnect()), [true]);
  await switchTo(projectB());
  eq('#761 another project loaded since: not the same', [ctrl.shows('pG761b'), await said(() => ctrl.openCloud('pG761b'))], [false, [false]]);
  // Only being opened, never shown: what is shown is still another project
  await seed('pG761c');
  await switchTo(projectB());
  const g = pauseLoadPersisted();
  const opening = ctrl.openCloud('pG761c');
  await wait(50);
  await ctrl.leaveForSwitch();
  g.open();
  await opening;
  eq('#761 left before it was shown: not the same one yet', [ctrl.pendingShared, ctrl.shows('pG761c'), await said(() => ctrl.reconnect())], ['pG761c', false, [false]]);
  // Saved as an own file since: the shared one is another project
  fileLoc = 'drive:vlastni761';
  const own = ctrl.shows('pG761c');
  ctrl.setCopyOwner(null); // (as Uložit jako does)
  fileLoc = null;
  eq('#761 made an own file since: another project, also when the file is gone', [own, ctrl.shows('pG761c')], [false, false]);
  // Written while the shared project was waited for: asked before it replaces what is shown; refused, that stays and is joined again
  const hs = host as unknown as { mayReplace?: () => Promise<boolean> };
  let asks = 0;
  let answer = false;
  hs.mayReplace = async () => (asks++, answer);
  const mine = ownerOf('pG761own');
  await seedShared('pG761own', 'owner');
  await switchTo(mine);
  const refused = await said(() => ctrl.openCloud('pG761b'));
  await wait(300);
  eq('#761 refused after the wait: nothing loaded, the own shared project joined again', [refused, asks, local.share?.pid, (priv.info as { pid: string } | null)?.pid], [[], 1, 'pG761own', 'pG761own']);
  // … also when the server had to be waited for: a change of it meanwhile is not shown in the project still open
  const far = 'pG761far';
  await cacheShare(far, 'editor');
  server.set(far, Y.encodeStateAsUpdate(seeded(sharedProject()).doc));
  await switchTo(projectB());
  connectivity.report(true);
  const applied = applyRemoteCalls;
  hs.mayReplace = async () => {
    asks++;
    await wait(20); // (a colleague's change comes by a timer)
    (ctrl as unknown as { events(c: () => unknown): { remote(): void } }).events(() => priv.session).remote();
    await wait(60);
    return false;
  };
  const refusedFar = await said(() => ctrl.openCloud(far));
  await wait(50);
  eq('#761 connected, asked: nothing of it in the project still open', [refusedFar, asks, applyRemoteCalls - applied, local.meta.title, priv.session === null], [[], 2, 0, 'Projekt B', true]);
  connectivity.report(false);
  // … a project only being opened (never shown) is not opened by a refusal
  await switchTo(projectB());
  const g2 = pauseLoadPersisted();
  const never = ctrl.openCloud('pG761c');
  await wait(50);
  await ctrl.leaveForSwitch();
  g2.open();
  await never;
  eq('#761 refused: a project that was never shown is not opened instead', [await said(() => ctrl.openCloud('pG761b')), (await wait(100), sameLoads.length), local.meta.title], [[], 0, 'Projekt B']);
  // … a colleague's project shown, one opening given up for another, that one refused: the shown one is joined again
  hs.mayReplace = async () => true;
  await ctrl.openCloud('pG761b');
  hs.mayReplace = async () => false;
  await ctrl.leaveForSwitch();
  const g3 = pauseLoadPersisted();
  const first = ctrl.openCloud('pG761c');
  await wait(50);
  await ctrl.leaveForSwitch();
  g3.open();
  await first;
  await seed('pG761d');
  await ctrl.openCloud('pG761d');
  await wait(300);
  eq('#761 the second of two openings refused: the project shown is joined again', [(priv.info as { pid: string } | null)?.pid, priv.loaded], ['pG761b', true]);
  // … also when it was only being joined again itself
  await ctrl.leaveForSwitch();
  const g4 = pauseShareInfo('pG761b');
  const again = ctrl.reconnect();
  await wait(50);
  await ctrl.leaveForSwitch();
  g4.open();
  await again;
  await ctrl.openCloud('pG761d');
  await wait(300);
  eq('#761 … also when that one was only being joined itself', [(priv.info as { pid: string } | null)?.pid, priv.loaded], ['pG761b', true]);
  // … written into while the other one was waited for: joining it again would show it without that
  const titleNow = () => local.meta.title;
  const g5 = pauseShareInfo('pG761d');
  const waited = ctrl.openCloud('pG761d');
  await wait(50);
  local.meta.title = 'Změněno při čekání';
  alerts.length = 0;
  g5.open();
  await waited;
  await wait(300);
  eq('#761 refused, the open one changed meanwhile: it stays with the change, not joined, said', [titleNow(), priv.session === null, ctrl.pendingShared, alerts.filter((a) => a.includes('kolegové ještě nemají')).length], ['Změněno při čekání', true, null, 1]);
  // … written into only while it is being joined again; left with something not sent; disconnected on purpose
  for (const what of ['joining', 'unsent', 'disconnected']) {
    await switchTo(projectB());
    hs.mayReplace = async () => true;
    await ctrl.openCloud('pG761b');
    await ctrl.openCloud('pG761b');
    hs.mayReplace = async () => false;
    alerts.length = 0;
    if (what === 'disconnected') await ctrl.leave();
    if (what === 'unsent') (ctrl as unknown as { newerCopyFailed: boolean }).newerCopyFailed = true;
    if (what === 'joining') {
      await ctrl.leaveForSwitch();
      const g7 = pauseShareInfo('pG761b');
      await ctrl.openCloud('pG761d');
      await wait(50);
      local.meta.title = 'Změněno při připojování';
      g7.open();
    } else await ctrl.openCloud('pG761d');
    await wait(300);
    eq(`#761 refused, the open one ${what}: not joined over it`, [priv.session === null, ctrl.pendingShared, titleNow() === 'Změněno při připojování', alerts.filter((a) => a.includes('kolegové ještě nemají')).length], [true, null, what === 'joining', what === 'disconnected' ? 0 : 1]);
  }
  // … refused twice in a row: the first joining ending does not end what holds for the second; opened on purpose, it is opened
  for (const purpose of [false, true]) {
    await switchTo(projectB());
    hs.mayReplace = async () => true;
    await ctrl.openCloud('pG761b');
    hs.mayReplace = async () => false;
    alerts.length = 0;
    await ctrl.leaveForSwitch();
    const one = pauseShareInfo('pG761b');
    await ctrl.openCloud('pG761d');
    await wait(50);
    const titleB = titleNow();
    local.meta.title = 'Psáno mezi tím';
    if (purpose) {
      (host as unknown as Record<string, unknown>).keepGuestCopy = async () => true;
      await ctrl.leaveForSwitch();
      await ctrl.openCloud('pG761b', false, false, true);
      one.open();
    } else {
      local.meta.title = titleB;
      await ctrl.leaveForSwitch();
      const two = pauseShareInfo('pG761b');
      await ctrl.openCloud('pG761d');
      await wait(50);
      one.open();
      await wait(50);
      local.meta.title = 'Psáno mezi tím';
      two.open();
    }
    await wait(300);
    eq(`#761 joined again twice${purpose ? ', the second time on purpose' : ''}`, [priv.loaded, titleNow() === 'Psáno mezi tím', alerts.filter((a) => a.includes('kolegové ještě nemají')).length], purpose ? [true, false, 0] : [false, true, 1]);
  }
  delete (host as unknown as Record<string, unknown>).keepGuestCopy;
  // … loaded from its backup since (other content than when it was left): joined again
  await switchTo(projectB());
  hs.mayReplace = async () => true;
  await ctrl.openCloud('pG761b');
  await switchTo(projectB());
  ctrl.restoredShared('pG761b');
  hs.mayReplace = async () => false;
  await ctrl.openCloud('pG761d');
  await wait(300);
  eq('#761 loaded from its backup, another refused: joined', [(priv.info as { pid: string } | null)?.pid, priv.loaded], ['pG761b', true]);
  // … its sharing ended while it was open: a refusal does not bring back the version kept then
  for (const again of [false, true]) {
    await seed('pG761e');
    await switchTo(projectB());
    hs.mayReplace = async () => true;
    await ctrl.openCloud('pG761e');
    hs.mayReplace = async () => false;
    if (again) {
      await ctrl.leaveForSwitch();
      const g6 = pauseShareInfo('pG761e');
      const back = ctrl.reconnect();
      await wait(50);
      await ctrl.leave();
      g6.open();
      await back;
    } else {
      await ctrl.openCloud('pG761e');
      await ctrl.leave();
    }
    await gone.sharedGone('pG761e', 'u1', false, '', true, () => true);
    const kept = keptUnsaved.length;
    sameLoads.length = 0;
    await ctrl.openCloud('pG761d');
    await wait(300);
    eq(`#761 the sharing of the open one ended${again ? ' while it was being joined' : ''}, another refused: nothing older is loaded over it`, [keptUnsaved.length - kept, sameLoads, priv.session === null], [0, [], true]);
  }
  hs.mayReplace = async () => (asks++, answer);
  asks = 1;
  await switchTo(projectB());
  answer = true;
  eq('#761 agreed: loaded', [await said(() => ctrl.openCloud('pG761b')), asks], [[false], 2]);
  eq('#761 the same one again: not asked', [await said(() => ctrl.openCloud('pG761b')), asks], [[true], 2]);
  await switchTo(mine);
  answer = false;
  const n = keptUnsaved.length;
  await gone.sharedGone('pG761b', 'u1', false, '', false, () => true);
  eq('#761 its sharing ended: the kept version does not replace what is written in another project either', [asks, keptUnsaved.length - n, (await wait(300), local.share?.pid), (priv.info as { pid: string } | null)?.pid], [3, 0, 'pG761own', 'pG761own']);
  delete hs.mayReplace;
  await switchTo(projectB());
  fileLoc = locBefore;
}

// #767. A colleague's project shown is joined to its sharing again after every opening of another one that failed; the
// window's backup knows it meanwhile; what can't be joined is said once and never joined.
{
  const cu = ctrl as unknown as { setUser(u: unknown): void };
  const flags = ctrl as unknown as { remoteApplyFailed: boolean; newerCopyFailed: boolean };
  const locBefore = fileLoc;
  fileLoc = null;
  const h = host as unknown as Record<string, unknown>;
  const kept: unknown[] = [];
  /** What is shown once a colleague's change came during the copying. */
  const keptShown: number[] = [];
  let room = true;
  h.keepGuestCopy = async (uid: string, pid: string) => {
    kept.push([uid, pid, local.meta.title, readOnly]);
    const applied = applyRemoteCalls;
    (ctrl as unknown as { events(c: () => unknown): { remote(): void } }).events(() => priv.session).remote(); // a colleague's change just then
    keptShown.push(applyRemoteCalls - applied);
    await wait(20);
    return room;
  };
  const failStart = (pid: string, e: Error) => {
    const f = Promise.reject(e);
    f.catch(() => undefined);
    ftGate.set(pid, f);
  };
  const S = Y.encodeStateAsUpdate(seeded(sharedProject()).doc);
  const show = async (pid: string) => {
    server.set(pid, S);
    await cacheShare(pid, 'editor');
    await putDoc({ key: `y:u1:${pid}`, state: S });
    await switchTo(projectB());
    await ctrl.openCloud(pid);
  };
  const joined = () => (priv.loaded ? ((priv.info as { pid: string } | null)?.pid ?? null) : null);
  const till = async (c: () => boolean) => {
    for (let i = 0; i < 100 && !c(); i++) await wait(10);
  };
  const apartSaid = () => alerts.filter((a) => a.includes('kolegové ještě nemají')).length;
  connectivity.report(true);
  for (const [name, err] of [['no access', new NoAccessError()], ['gone', new SharedGoneError()], ['network', new Error('Failed to get document because the client is offline.')]] as const) {
    const [pid, other] = [`pG767${name[0]}`, `pG767${name[0]}x`];
    await show(pid);
    await cacheShare(other, 'editor');
    failStart(other, err);
    alerts.length = 0;
    const loads = sameLoads.length;
    await ctrl.openCloud(other);
    await till(() => joined() === pid);
    eq(`#767 another project not opened (${name}): said, the one shown is joined again, nothing copied`, [joined(), alerts.length, sameLoads.slice(loads), ctrl.shownGuestPid, kept.length], [pid, 1, [true], pid, 0]);
    // … written in it while the other one was tried
    let go!: (e: Error) => void;
    const gate = new Promise<void>((_, no) => (go = no));
    gate.catch(() => undefined);
    ftGate.set(other, gate);
    await cacheShare(other, 'editor');
    const trying = ctrl.openCloud(other);
    await wait(50);
    eq(`#767 … while it is tried, the backup knows the one shown (${name})`, ctrl.shownGuestPid, pid);
    local.meta.title = 'Psáno při čekání';
    eq(`#767 … and that something of it is nowhere else (${name})`, ctrl.guestUnsent(false), true);
    go(err);
    await trying;
    await till(() => joined() === pid);
    eq(`#767 … what was written goes into a copy first, read-only meanwhile (${name})`, [joined(), kept.splice(0), local.meta.title, readOnly, apartSaid()], [pid, [['u1', pid, 'Psáno při čekání', true]], 'Sdílený film', false, 0]);
    ftGate.delete(other);
  }
  // Restored from its backup
  await show('pG767r');
  await switchTo(projectB());
  ctrl.restoredShared('pG767r');
  eq('#767 restored: known to the backup before it is joined, nothing unsent', [ctrl.shownGuestPid, ctrl.guestUnsent(false), ctrl.guestUnsent(true)], ['pG767r', false, true]);
  await switchTo(projectB());
  eq('#767 … another project loaded: no more', ctrl.shownGuestPid, null);
  // No room for the copy
  ctrl.restoredShared('pG767r');
  ctrl.setCopyOwner('u1');
  ctrl.restoredShared('pG767r');
  local.meta.title = 'Nemá kam';
  room = false;
  alerts.length = 0;
  await ctrl.reconnect();
  await ctrl.reconnect(true);
  await wait(50);
  eq('#767 no room for the copy: it stays, not joined, said once', [joined(), local.meta.title, ctrl.shownGuestPid, apartSaid(), readOnly, kept.splice(0).length], [null, 'Nemá kam', null, 1, false, 1]);
  room = true;
  // What must not be joined: said once, whatever happens then
  for (const what of ['remoteApplyFailed', 'newerCopyFailed'] as const) {
    await show('pG767r');
    flags[what] = true;
    if (what === 'newerCopyFailed') {
      (ctrl as unknown as { docTooNew: boolean }).docTooNew = true; // (nothing is sent any more)
      local.meta.title = 'Neodeslané';
    }
    alerts.length = 0;
    await ctrl.leaveForSwitch();
    await ctrl.reconnect(true);
    await ctrl.reconnect(true);
    await wait(50);
    eq(`#767 ${what}: not joined, said once, the backup never joins it`, [joined(), ctrl.shownGuestPid, ctrl.pendingShared, apartSaid(), kept.length], [null, null, null, 1, 0]);
    await ctrl.openCloud('pG767r', false, false, true);
    eq(`#767 ${what}: opened on purpose, joined – what has no copy goes into one first`, [joined(), kept.splice(0).length], ['pG767r', what === 'newerCopyFailed' ? 1 : 0]);
  }
  // Refused in the question about its link: said once, not asked again by itself
  await show('pG767q');
  await ctrl.leaveForSwitch();
  failStart('pG767q', new OpenCancelledError());
  alerts.length = 0;
  const asked = ftStarts.get('pG767q') ?? 0;
  await deleteDocs('y:u1:pG767q');
  await ctrl.reconnect(true);
  await wait(200);
  eq('#767 the link’s question refused: asked once, said, not joined', [(ftStarts.get('pG767q') ?? 0) - asked, alerts.filter((a) => a.includes('nepřipojený ke sdílení')).length, ctrl.shownGuestPid], [1, 1, null]);
  ftGate.delete('pG767q');
  // One only being opened when another opening came to nothing: the one shown is joined, not that one
  for (const ms of [0, 30]) {
    await show('pG767r');
    await cacheShare('pG767x9', 'editor');
    const p9 = pauseLoadPersisted();
    const slow = ctrl.openCloud('pG767x9');
    if (ms) await wait(ms); // (0: the session before it is still being left)
    await ctrl.leaveForSwitch();
    p9.open();
    await slow;
    await ctrl.reconnect(true);
    eq(`#767 an opening given up${ms ? '' : ' at once'} for one that failed: the project shown is joined`, joined(), 'pG767r');
  }
  // Being shared as the user's own: not joined meanwhile
  await ctrl.leaveForSwitch();
  const sh = ctrl as unknown as { sharingStarts: number; loads: number };
  sh.sharingStarts = sh.loads;
  await ctrl.reconnect(true);
  const meanwhile = joined();
  sh.sharingStarts = -1;
  await ctrl.reconnect(true);
  eq('#767 not joined while it is being shared as an own one', [meanwhile, joined()], [null, 'pG767r']);
  // … the sharing not started: joined again – but never in the way of another project opened meanwhile
  server.set('pG767x9', S);
  for (const another of [false, true]) {
    await ctrl.openCloud('pG767r');
    await ctrl.leaveForSwitch();
    let refuse = () => {};
    const claim = new Promise<void>((r) => (refuse = r));
    h.claimShared = async () => (await claim, false);
    const starting = ctrl.startSharing();
    const p10 = another ? pauseLoadPersisted() : null;
    const other = another ? ctrl.openCloud('pG767x9') : null;
    await wait(30);
    refuse();
    await starting;
    await wait(30);
    p10?.open();
    await other;
    await till(() => joined() !== null);
    eq(`#767 the sharing not started${another ? ', another project opened meanwhile: that one' : ': the colleague’s joined again'}`, joined(), another ? 'pG767x9' : 'pG767r');
    delete h.claimShared;
  }
  await ctrl.openCloud('pG767r');
  // Another project may be opened over it without a question?
  await ctrl.leaveForSwitch();
  const same9 = ctrl.guestKept(false);
  local.meta.title = 'Jen tady';
  eq('#767 not joined: asked before another project only when something was written', [same9, ctrl.guestKept(false)], [true, false]);
  // Edits this device had no room for (neither the queue nor its copy): a copy before the shared version replaces them
  await show('pG767r');
  const se = priv.session as unknown as { unqueued: number; persist(): Promise<boolean> };
  se.unqueued = 1;
  se.persist = async () => false;
  await ctrl.leaveForSwitch();
  const unsentNow = ctrl.guestUnsent(false);
  local.meta.title = 'Jen v okně';
  await ctrl.reconnect(true);
  eq('#767 not stored on the device: said in the backup, kept as a copy, joined', [unsentNow, joined(), kept.splice(0).length], [true, 'pG767r', 1]);
  // The joining given up for another opening that then came to nothing: joined all the same
  await ctrl.leaveForSwitch();
  const pause = pauseShareInfo('pG767r');
  const given = ctrl.reconnect(true);
  await wait(30);
  await ctrl.leaveForSwitch();
  pause.open();
  await given;
  await ctrl.reconnect(true);
  eq('#767 the joining given up for an opening that failed: joined again', joined(), 'pG767r');
  // Saved as an own file while it waits, or while it is being joined: the colleague's never takes its place
  for (const running of [false, true]) {
    await show('pG767r');
    await switchTo(projectB());
    ctrl.restoredShared('pG767r');
    const p2 = running ? pauseShareInfo('pG767r') : null;
    const run = running ? ctrl.reconnect(true) : null;
    await wait(30);
    fileLoc = 'local:/projekty/Moje/Moje.aidraft.json';
    ctrl.setCopyOwner(null);
    p2?.open();
    await run;
    await ctrl.reconnect(true);
    await wait(50);
    eq(`#767 saved as an own file${running ? ' while it is being joined' : ''}: stays`, [joined(), local.meta.title, ctrl.pendingShared, ctrl.shownGuestPid], [null, 'Projekt B', null, null]);
    fileLoc = null;
  }
  await show('pG767r');
  // Written and taken back: the same as the shared version, no copy
  await show('pG767s');
  await ctrl.leaveForSwitch();
  local.meta.title = 'Jiné';
  ctrl.restoredShared('pG767s');
  local.meta.title = 'Sdílený film';
  kept.length = 0;
  await ctrl.reconnect(true);
  eq('#767 the same as the shared version: joined without a copy', [joined(), kept.length], ['pG767s', 0]);
  eq('#767 nothing of the shared version is shown while the copy is being saved', [keptShown.length > 0, keptShown.some((n) => n > 0)], [true, false]);
  // The sharing of the one shown ended before it was joined, nothing of it on this device: it stays, said, never tried again
  await cacheShare('pG767g2', 'editor');
  await switchTo(projectB());
  ctrl.restoredShared('pG767g2');
  failStart('pG767g2', new SharedGoneError());
  alerts.length = 0;
  await ctrl.reconnect(true);
  await till(() => alerts.length > 0);
  eq('#767 its sharing ended: it stays, said what to do, not joined any more', [local.meta.title, alerts.length, alerts[0]?.includes('Projekt zůstává otevřený'), ctrl.shownGuestPid, joined()], ['Projekt B', 1, true, null, null]);
  ftGate.delete('pG767g2');
  await show('pG767r');
  // Left on purpose
  await ctrl.leave();
  await ctrl.reconnect(true);
  eq('#767 disconnected on purpose: not joined again', [joined(), ctrl.shownGuestPid], [null, null]);
  // No access to the one shown: said what to do, not tried again
  await deleteDocs('y:u1:pG767r');
  await switchTo(projectB());
  ctrl.restoredShared('pG767r');
  failStart('pG767r', new NoAccessError());
  alerts.length = 0;
  await ctrl.reconnect(true);
  eq('#767 no access to the one shown: said, Uložit jako, not joined any more', [alerts.length, alerts[0]?.includes('Uložit jako'), ctrl.shownGuestPid, ctrl.pendingShared], [1, true, null, null]);
  ftGate.delete('pG767r');
  // Another account
  await switchTo(projectB());
  ctrl.restoredShared('pG767r');
  cu.setUser({ uid: 'u9', name: 'Cizí', email: '', photo: null });
  await ctrl.reconnect();
  eq('#767 another account: never joined under it', [joined(), ctrl.shownGuestPid, ctrl.pendingShared], [null, null, null]);
  cu.setUser({ uid: 'u1', name: 'Eva', email: '', photo: null });
  await switchTo(projectB());
  delete h.keepGuestCopy;
  connectivity.report(false);
  fileLoc = locBefore;
}

// #584 (D-204). A colleague's project open when its account signs out: closed in the same step, its work kept for
// that account; its content is the account's only also after its session ended.
{
  const cu = ctrl as unknown as { setUser(u: unknown): void; doSignOut(): Promise<void> };
  const A = { uid: 'u1', name: 'Eva', email: '', photo: null };
  const C = { uid: 'u9', name: 'Cizí', email: '', photo: null };
  const locBefore = fileLoc;
  fileLoc = null;
  const kept: { uid: string; pid: string | null; text: string; stored?: boolean }[] = [];
  let closed = 0;
  let mayClose = true;
  const h = host as unknown as Record<string, unknown>;
  const order: string[] = [];
  const told: boolean[] = [];
  h.finishEditing = () => void order.push('finish');
  h.keepForAccount = async (uid: string, pid: string | null, stored: Promise<boolean>) => {
    order.push('keep');
    const k: (typeof kept)[number] = { uid, pid, text: JSON.stringify(local) };
    kept.push(k);
    k.stored = await stored;
    return true;
  };
  h.sharedClosed = (joined: boolean) => void told.push(joined);
  h.closeShared = () => {
    closed++;
    showOtherProject();
    ctrl.noteLoaded(local);
  };
  h.mayCloseShared = async () => mayClose;
  const loadWas = onLoad;
  const during: unknown[] = [];
  onLoad = (p) => {
    during.push([ctrl.isGuest, ctrl.shownGuestPid]); // the previous project still shown
    ctrl.noteLoaded(p);
  };
  const openGuest = async (pid: string) => {
    const S = seeded(sharedProject());
    server.set(pid, Y.encodeStateAsUpdate(S.doc));
    await cacheShare(pid, 'editor');
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
    return ctrl.openCloud(pid);
  };
  cu.setUser(A);
  eq('#584: opened as a guest – the copy is the account’s', [await openGuest('pG584a'), ctrl.isGuest, ctrl.copyOwner], [true, true, 'u1']);
  eq('#584: while it was being opened, the project still shown was not taken for it', [during, ctrl.shownGuestPid], [[[true, null]], 'pG584a']);
  editorBlocks = [...editorBlocks, { id: 'g584', type: 'action', text: 'Rozepsáno hostem.' }];
  cu.setUser(C); // another account, without waiting for anything
  eq('#584: another account – closed at once, its content kept for the first one', [closed, local.meta.title, ctrl.copyOwner, kept.map((k) => [k.uid, k.pid])], [1, 'Můj jiný projekt', null, [['u1', 'pG584a']]]);
  await wait(60);
  eq('#584: what was typed is in the account’s copy on the device', [(await stored('pG584a'))?.includes('Rozepsáno hostem.') ?? false, priv.session === null], [true, true]);
  eq('#584: editing finished first, stored in the shared copy, told', [order, kept[0].stored, kept[0].text.includes('Můj jiný projekt'), told], [['finish', 'keep'], true, false, [true]]);
  const sent = (await db.sync_queue.where('key').equals('pG584a').toArray()).filter((i) => i.kind === 'yjs');
  eq('#584: … and waits to be sent under its account only', [sent.length > 0, sent.every((i) => JSON.stringify(i).includes('"u1"'))], [true, true]);
  // The same account again: the project with the edit is back
  cu.setUser(A);
  eq('#584: the same account again – opened with the unsent edit', [await ctrl.openCloud('pG584a'), JSON.stringify(local).includes('Rozepsáno hostem.')], [true, true]);
  // Signing out: refused (nothing lost), then done. Nothing unsent as far as it knows (the open project's session adds
  // to the queue at any time), so no question: this page has no dialogs, nobody would answer it.
  const queued = db.sync_queue.toArray;
  const signOut = async () => {
    db.sync_queue.toArray = (async () => []) as unknown as typeof queued;
    const how = await Promise.race([cu.doSignOut().then(() => 'done'), wait(10_000).then(() => 'hangs')]);
    db.sync_queue.toArray = queued;
    eq('#584: signing out ends', how, 'done');
  };
  mayClose = false;
  await signOut();
  eq('#584: signing out refused – still open and signed in', [closed, ctrl.isGuest, ctrl.user?.uid], [1, true, 'u1']);
  mayClose = true;
  await signOut();
  eq('#584: signed out – closed', [closed, ctrl.user, ctrl.copyOwner, local.meta.title], [2, null, null, 'Můj jiný projekt']);
  // Disconnected (the session ended, the content stays): still the account's
  cu.setUser(A);
  await openGuest('pG584b');
  await ctrl.leave();
  eq('#584: disconnected – still the account’s', [ctrl.isGuest, ctrl.copyOwner], [false, 'u1']);
  // … saved as an own file: the user's own, never closed
  fileLoc = 'local:/projekty/Kopie/Kopie.aidraft.json';
  cu.setUser(null);
  eq('#584: saved as an own file – stays open', [ctrl.copyOwner, closed], [null, 2]);
  fileLoc = null;
  cu.setUser(A);
  await openGuest('pG584c');
  await ctrl.leave();
  cu.setUser(null);
  eq('#584: disconnected, signed out – closed, kept without the project to join', [closed, kept[kept.length - 1].pid], [3, null]);
  await wait(20);
  eq('#584: … told as a copy', told[told.length - 1], false);
  // Nothing may be sent from what is shown (a newer app's document, the safe mode): a copy of its own, never joined
  cu.setUser(A);
  await openGuest('pG584d');
  priv.loaded = false;
  cu.setUser(null);
  await wait(20);
  eq('#584: not sent from here – kept as a copy, not joined', [closed, kept[kept.length - 1].pid, kept[kept.length - 1].stored], [4, null, false]);
  // Joined, but the shared copy could not be stored: said to the keeper
  cu.setUser(A);
  await openGuest('pG584e');
  (priv.session as unknown as { persistNow(): Promise<boolean> }).persistNow = async () => false;
  cu.setUser(null);
  await wait(20);
  eq('#584: the shared copy not stored – the keeper knows', [closed, kept[kept.length - 1].pid, kept[kept.length - 1].stored], [5, 'pG584e', false]);
  // Kept only in the file the user downloaded, as agreed: no message
  cu.setUser(A);
  await openGuest('pG584h');
  await ctrl.leave();
  const keepWas = h.keepForAccount;
  h.keepForAccount = async () => 'file';
  const toldWas = told.length;
  alerts.length = 0;
  cu.setUser(null);
  await wait(20);
  eq('#584: only in the downloaded file, as agreed – closed without a message', [closed, told.length - toldWas, alerts.length], [6, 0, 0]);
  h.keepForAccount = keepWas;
  closed = 3;
  // The shared project could not be shown over what is here: its backup never joins it again (it would be replaced)
  cu.setUser(A);
  await openGuest('pG584f');
  const flags = ctrl as unknown as { remoteApplyFailed: boolean; sharedGone(pid: string, uid: string, own: boolean, title: string, showing: boolean, still: () => boolean): Promise<void> };
  flags.remoteApplyFailed = true;
  eq('#584: not following the shared project – not joined by its backup', [ctrl.isGuest, ctrl.shownGuestPid], [true, null]);
  await ctrl.leave();
  // Sharing ended: the version kept of a colleague's project is the account's, of an own one (opened by its card or link) too (#831)
  const owners: (string | null)[] = [];
  for (const role of ['editor', 'owner'] as const) {
    const pid = `pG584gone${role}`;
    await cacheShare(pid, role);
    await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(seeded(sharedProject()).doc) });
    await flags.sharedGone(pid, 'u1', false, '', false, () => true);
    owners.push(ctrl.copyOwner);
  }
  eq('#584: sharing ended – whose the kept version is', owners, ['u1', 'u1']);
  // An own project (also shared) stays as it is
  cu.setUser(A);
  local = sharedProject();
  local.share = { pid: 'pOwn584', owner: 'u1' };
  ctrl.noteLoaded(local);
  cu.setUser(null);
  eq('#584: an own shared project stays open', [closed, local.share?.pid], [3, 'pOwn584']);
  cu.setUser(A);
  await wait(20);
  delete h.keepForAccount;
  delete h.finishEditing;
  delete h.sharedClosed;
  delete h.closeShared;
  delete h.mayCloseShared;
  onLoad = loadWas;
  fileLoc = locBefore;
}

// G4 F2. A shared project id must be a Firestore id: a project file's `share.pid` with anything else
// (e.g. "<uid>:<pid>" – another account's local keys) is never opened, nothing is read or removed.
{
  const bad = 'u2:pR63';
  await putDoc({ key: `y:${bad}`, state: Y.encodeStateAsUpdate(seeded(sharedProject()).doc) });
  alerts.length = 0;
  connectivity.report(true);
  const ok = await ctrl.openCloud(bad, false);
  eq('F2: an invalid shared project id is refused, nothing removed', [ok, priv.session === null, !!(await getDoc(`y:${bad}`)), alerts.some((a) => a.includes('neplatný'))], [false, true, true, true]);
  connectivity.report(false);
}

// P1. The owner's session lets phase 2 convert from its first real write (D-084): the mark is set then,
// never by an editor's session (an owner on an older version could not read converted items).
for (const role of ['owner', 'editor'] as const) {
  const s = new CollabSession(new QuietTransport(), role, { uid: 'u1', name: 'Eva', photo: null, color: '#000' }, { remote() {}, peers() {}, status() {} });
  const pr = project();
  await s.start(clone(pr));
  const changed = clone(pr);
  changed.notes.push({ ...changed.notes[0], id: 'pn1', text: 'nová poznámka' });
  s.pushData(changed);
  eq(`P1 ${role}: conversion mark after the first write`, [s.engine.doc.getMap('layout').get('img'), s.read(clone(pr)).notes.length], [role === 'owner' ? 1 : undefined, 2]);
  await s.stop();
}

// G4 #229: leaving a colleague's project before another one is opened – joined again (reconnect) until another
// project is loaded; an owner's or a local room's session leaves nothing to join (its own sharing reconnects).
{
  await open('editor', project());
  priv.info = { pid: 'PGUEST229', title: 'Kolegův', role: 'editor', link: 'edit', local: false, ownerName: 'Kolega' };
  ctrl.pendingShared = null;
  await ctrl.leaveForSwitch();
  eq('G4 #229 guest left for another project: its project is the one to join again', [ctrl.pendingShared, ctrl.active], ['PGUEST229', false]);
  ctrl.noteLoaded(project());
  eq('G4 #229 … forgotten once another project is loaded', ctrl.pendingShared, null);
  await open('editor', project());
  priv.info = { pid: 'POWN229', title: 'Můj', role: 'owner', link: 'edit', local: false, ownerName: '' };
  await ctrl.leaveForSwitch();
  eq('G4 #229 owner left: nothing pending (own sharing reconnects from the project)', ctrl.pendingShared, null);
  // G4 #234: another account signed in – a colleague's project left by the previous one is never joined under it;
  // known before anyone signed in (after a restart) – kept for the first sign-in.
  const cu = ctrl as unknown as { user: unknown; setUser(u: unknown): void };
  const u0 = cu.user;
  ctrl.pendingShared = 'PGUEST234';
  cu.setUser({ uid: 'jinyUcet234', name: 'Jiný', email: '', photo: null });
  eq('G4 #234 account changed: the project to join again forgotten', ctrl.pendingShared, null);
  cu.setUser(null);
  ctrl.pendingShared = 'PRESTART234';
  cu.setUser({ uid: 'prvni234', name: 'První', email: '', photo: null });
  eq('G4 #234 first sign-in (nobody before): kept', ctrl.pendingShared, 'PRESTART234');
  ctrl.pendingShared = null;
  cu.setUser(u0);
}


// #559: the server changed the account's access while a colleague's project is open.
{
  const until = async (c: () => boolean, ms = 2_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end && !c()) await wait(5);
    return c();
  };
  /** A transport whose handlers the test holds; `refuse` = the next connections fail with it. */
  class GateTransport implements Transport {
    h: TransportHandlers | null = null;
    refuse: Error | null = null;
    starts = 0;
    async start(h: TransportHandlers) {
      this.starts++;
      if (this.refuse) throw this.refuse;
      this.h = h;
      h.status('online');
    }
    send() {}
    presence() {}
    async stop() {
      this.h = null;
    }
  }
  const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };

  // a) The session: another role -> reopened with it (the same role, nothing); sharing ended -> gone.
  {
    const t = new GateTransport();
    const got: string[] = [];
    const s = new CollabSession(t, 'editor', me, { remote() {}, peers() {}, status() {}, roleChanged: (r) => void got.push(`role:${r}`), gone: () => void got.push('gone'), access: (m) => void got.push(`access:${m}`) });
    await s.start(project());
    t.h!.access!(new RoleChangedError('editor'));
    t.h!.access!(new RoleChangedError('viewer'));
    t.h!.access!(new SharedGoneError());
    await wait(10);
    eq('#559 session: another role -> reopened with it, the same role -> nothing; ended -> gone', got, ['role:viewer', 'gone']);
    await s.stop();
    // Reported while still connecting (before the session counts as connected): handled once connected.
    class EarlyTransport extends GateTransport {
      async start(h: TransportHandlers) {
        await super.start(h);
        h.access!(new RoleChangedError('viewer'));
      }
    }
    const early: string[] = [];
    const s2 = new CollabSession(new EarlyTransport(), 'editor', me, { remote() {}, peers() {}, status() {}, roleChanged: (r) => void early.push(r) });
    await s2.start(project());
    await wait(10);
    eq('#559 session: a change reported while connecting is handled once connected', early, ['viewer']);
    await s2.stop();
  }

  // b) The controller: no access now -> read-only at once with a clear message; back -> editable again.
  {
    connectivity.report(true);
    await ctrl.leave();
    local = project();
    editorBlocks = clone(local.blocks);
    const t = new GateTransport();
    const s = new CollabSession(t, 'editor', me, priv.events() as never);
    priv.session = s;
    priv.sessionLoads = priv.loads;
    await s.start(clone(local));
    priv.loaded = true;
    priv.info = { pid: null, title: 'Film', role: 'editor', link: 'off', local: true, ownerName: 'A' };
    priv.renderStatus();
    readOnly = false;
    alerts.length = 0;
    t.refuse = new NoAccessError(NO_ACCESS_PEOPLE);
    t.h!.access!(new NoAccessError(NO_ACCESS_PEOPLE));
    await until(() => readOnly && alerts.length > 0);
    eq('#559 no access while open: read-only at once', [readOnly, s.noAccess, s.isConnected], [true, NO_ACCESS_PEOPLE, false]);
    eq('#559 … the status says why (and „jen pro čtení“)', [statusEl().textContent.includes(NO_ACCESS_PEOPLE), statusEl().textContent.includes('jen pro čtení')], [true, true]);
    eq('#559 … a message says so and that the unsent edits stay', alerts.some((a) => a.includes('Film') && a.includes('je teď jen pro čtení') && a.includes(NO_ACCESS_PEOPLE) && a.includes('zůstává v tomto zařízení')), true);
    await wait(30);
    eq('#559 … not tried again at once (the loss was just checked)', t.starts, 1);
    connectivity.report(false);
    connectivity.report(true); // the connection back: tried again
    await until(() => t.starts >= 2);
    eq('#559 … tried again when the connection came back, refused: still read-only, said once', [t.starts, readOnly, alerts.filter((a) => a.includes('je teď jen pro čtení')).length], [2, true, 1]);
    t.refuse = null;
    alerts.length = 0;
    connectivity.report(false);
    connectivity.report(true);
    await until(() => !readOnly);
    eq('#559 access back: editable again, said', [readOnly, s.noAccess, s.isConnected, alerts.some((a) => a.includes('se vrátil'))], [false, '', true, true]);
    eq('#559 … the status shows editing again', statusEl().textContent.includes('úpravy · synchronizováno'), true);
    // #566 b: the transport's listeners ended, the access unchanged – the session connects again by itself (stop,
    // start), nothing said, still editable.
    {
      const before = t.starts;
      alerts.length = 0;
      t.h!.reconnect!();
      await until(() => t.starts > before && s.isConnected);
      eq('#566 b: asked to listen again – connected again, nothing said, editable', [t.starts - before, s.isConnected, readOnly, alerts.length], [1, true, false, 0]);
    }
    // #566: lost while the Projects page is over the project – no message now (the status and read-only still
    // follow); said when the user goes back to it („Pokračovat“), once; never after the project was left.
    hubShown = true;
    alerts.length = 0;
    t.refuse = new NoAccessError(NO_ACCESS_PEOPLE);
    t.h!.access!(new NoAccessError(NO_ACCESS_PEOPLE));
    await until(() => readOnly);
    await wait(20);
    eq('#566: lost with the Projects page shown – read-only, no message yet', [readOnly, alerts.length], [true, 0]);
    hubShown = false;
    ctrl.projectShown();
    ctrl.projectShown();
    await wait(20);
    eq('#566: back to the project – said once', alerts.filter((a) => a.includes('je teď jen pro čtení')).length, 1);
    hubShown = true;
    alerts.length = 0;
    t.refuse = null;
    connectivity.report(false);
    connectivity.report(true);
    await until(() => !readOnly);
    alerts.length = 0;
    // Lost and back again while the Projects page is shown: neither said (the loss was never seen).
    t.refuse = new NoAccessError(NO_ACCESS_PEOPLE);
    t.h!.access!(new NoAccessError(NO_ACCESS_PEOPLE));
    await until(() => readOnly);
    t.refuse = null;
    connectivity.report(false);
    connectivity.report(true);
    await until(() => !readOnly);
    await wait(20);
    hubShown = false;
    ctrl.projectShown();
    await wait(20);
    eq('#566: lost and back while the Projects page was shown – nothing said, not even on return', alerts.filter((a) => a.includes('je teď jen pro čtení') || a.includes('se vrátil')), []);
    hubShown = true;
    t.refuse = new NoAccessError(NO_ACCESS_PEOPLE);
    t.h!.access!(new NoAccessError(NO_ACCESS_PEOPLE));
    await until(() => readOnly);
    await ctrl.leave();
    hubShown = false;
    ctrl.projectShown();
    await wait(20);
    eq('#566: the project left meanwhile (another opened) – never said', alerts.filter((a) => a.includes('je teď jen pro čtení')).length, 0);
    t.refuse = null;
    connectivity.report(false);
  }


  // d) Opened from the local copy (offline) and the access is found lost when connecting: read-only and said too.
  {
    connectivity.report(true);
    await ctrl.leave();
    local = project();
    editorBlocks = clone(local.blocks);
    const t = new GateTransport();
    t.refuse = new NoAccessError(NO_ACCESS_PEOPLE);
    const s = new CollabSession(t, 'editor', me, priv.events() as never);
    priv.session = s;
    priv.sessionLoads = priv.loads;
    priv.loaded = true;
    priv.info = { pid: null, title: 'Film', role: 'editor', link: 'off', local: true, ownerName: 'A' };
    readOnly = false;
    alerts.length = 0;
    void s.connectInBackground();
    await until(() => readOnly && alerts.length > 0);
    eq('#559 found when connecting: read-only, said', [readOnly, s.noAccess, alerts.some((a) => a.includes('je teď jen pro čtení'))], [true, NO_ACCESS_PEOPLE, true]);
    await ctrl.leave();
    connectivity.report(false);
  }

  // e) What was typed before the loss (the server refusing it already) stays queued and in the local copy, is
  //    never delivered without the access, and goes once the access is back.
  {
    const pid = 'pT559queue';
    server.set(pid, Y.encodeStateAsUpdate(seeded(sharedProject()).doc));
    ftDeny.add(pid);
    connectivity.report(true);
    const got: (string | null)[] = [];
    const s = new CollabSession(new FirestoreTransport(pid, { uid: 'u1', name: 'Eva', email: '', photo: null } as never, true), 'editor', me, { remote() {}, peers() {}, status() {}, access: (m) => void got.push(m) }, pid);
    await s.start();
    const pr = s.read(sharedProject());
    pr.blocks.push(B('t559', 'action', 'napsáno před odebráním'));
    s.pushBlocks(pr.blocks);
    for (let i = 0; i < 100 && (await outbox(pid)) === 0; i++) await wait(10);
    eq('#559 e: typed, the server refuses it – queued', (await outbox(pid)) > 0, true);
    ftH.get(pid)!.access!(new NoAccessError(NO_ACCESS_PEOPLE));
    for (let i = 0; i < 100 && !got.length; i++) await wait(10);
    const sentBefore = sent.get(pid) ?? 0;
    ftDeny.delete(pid); // the server would take it now – but the session has no access: nothing delivered
    const { syncQueue } = await import('../src/local/syncqueue');
    syncQueue.flushSoon();
    await wait(600); // and the local copy written (400 ms after a change)
    eq('#559 e: lost – said, still queued, never delivered, in the local copy', [got, (await outbox(pid)) > 0, (sent.get(pid) ?? 0) - sentBefore, (await stored(pid))?.includes('napsáno před odebráním')], [[NO_ACCESS_PEOPLE], true, 0, true]);
    connectivity.report(false);
    connectivity.report(true); // the connection back: connected again (the access was returned)
    for (let i = 0; i < 300 && ((await outbox(pid)) > 0 || !s.isConnected); i++) await wait(10);
    eq('#559 e: access back – said, delivered, the queue empty', [got, s.noAccess, (sent.get(pid) ?? 0) > sentBefore, await outbox(pid)], [[NO_ACCESS_PEOPLE, null], '', true, 0]);
    await s.stop();
    connectivity.report(false);
    server.delete(pid);
  }

  // f) Edits of this device that wait (another role, no access): the status never says „synchronizováno“ (#559,
  //    third observation) – a reader is told they are seen only here.
  {
    const { syncQueue } = await import('../src/local/syncqueue');
    const pid = 'pT559status';
    await open('viewer', project());
    priv.info = { pid, title: 'Film', role: 'viewer', link: 'off', local: false, ownerName: 'A', people: [], member: 'viewer' };
    priv.renderStatus();
    await syncQueue.enqueue('yjs', pid, new Uint8Array([0, 0]), false, 'u1');
    for (let i = 0; i < 100 && !statusEl().textContent.includes('čeká'); i++) await wait(10);
    eq('#559 f: a reader with an unsent edit – not „synchronizováno“, said it waits and is seen only here', [statusEl().textContent.includes('synchronizováno'), statusEl().textContent.includes('neodesláno – 1 změna čeká na odeslání'), statusEl().textContent.includes('(vidíte ji jen vy, odešle se, až budete mít právo úprav)')], [false, true, true]);
    await syncQueue.enqueue('yjs', pid, new Uint8Array([0, 0]), false, 'u1');
    for (let i = 0; i < 100 && !statusEl().textContent.includes('2 změny'); i++) await wait(10);
    eq('#645: two of them – the verbs by the count', statusEl().textContent.includes('neodesláno – 2 změny čekají na odeslání (vidíte je jen vy, odešlou se, až budete mít právo úprav)'), true);
    await syncQueue.discard('yjs', pid, () => true);
    for (let i = 0; i < 100 && !statusEl().textContent.includes('synchronizováno'); i++) await wait(10);
    eq('#559 f: nothing waits any more – „synchronizováno“ again', statusEl().textContent.includes('synchronizováno'), true);
    await ctrl.leave();
    // #649: waiting because of the daily limit – the reason is said, and only as long as it lasts.
    const pidL = 'pT649limit';
    await open('editor', project());
    priv.info = { pid: pidL, title: 'Film', role: 'editor', link: 'off', local: false, ownerName: 'A', people: [], member: 'editor' };
    priv.renderStatus();
    const as = syncQueue.refusedAs;
    syncQueue.refusedAs = (kind, key) => (kind === 'yjs' && key === pidL ? 'resource-exhausted' : undefined);
    await syncQueue.enqueue('yjs', pidL, new Uint8Array([0, 0]), false, 'u1');
    for (let i = 0; i < 100 && !statusEl().textContent.includes('limit'); i++) await wait(10);
    eq('#649: the daily limit – the count and the reason', statusEl().textContent.includes('1 změna čeká na odeslání (nejspíš je vyčerpaný denní limit cloudu)'), true);
    syncQueue.refusedAs = as;
    syncQueue.flushSoon(); // the queue changed: the same count, no reason any more
    for (let i = 0; i < 100 && statusEl().textContent.includes('limit'); i++) await wait(10);
    eq('#649: … over: the reason gone', [statusEl().textContent.includes('limit'), statusEl().textContent.includes('1 změna čeká na odeslání')], [false, true]);
    await syncQueue.discard('yjs', pidL, () => true);
    await ctrl.leave();
    // #788: what a closed window left on the device and nobody has taken over yet waits too.
    await open('editor', project());
    priv.info = { pid: 'pT788left', title: 'Film', role: 'editor', link: 'off', local: false, ownerName: 'A', people: [], member: 'editor' };
    priv.renderStatus();
    let tails = 1;
    priv.session.tailsWaiting = async () => tails;
    const saysAll = statusEl().textContent.includes('synchronizováno');
    (priv as unknown as { events(mine: () => unknown): { waits?(): void } }).events(() => priv.session).waits?.();
    for (let i = 0; i < 100 && !statusEl().textContent.includes('čeká'); i++) await wait(10);
    eq('#788: left by a closed window – not „synchronizováno“', [saysAll, statusEl().textContent.includes('synchronizováno'), statusEl().textContent.includes('1 změna čeká na odeslání')], [true, false, true]);
    tails = 0;
    (priv as unknown as { events(mine: () => unknown): { waits?(): void } }).events(() => null).waits?.(); // (another session's event says nothing)
    await wait(300);
    const still = statusEl().textContent.includes('čeká');
    (priv as unknown as { events(mine: () => unknown): { waits?(): void } }).events(() => priv.session).waits?.();
    for (let i = 0; i < 100 && !statusEl().textContent.includes('synchronizováno'); i++) await wait(10);
    eq('#788: … taken over', [still, statusEl().textContent.includes('synchronizováno')], [true, true]);
    await ctrl.leave();
  }

  // #581: what was loaded counts only until something else is shown (a session that may not send, a colleague's change)
  {
    const q = priv as unknown as { loadedPrint: unknown; docTooNew: boolean; applyRemote(p: Project): void };
    await open('editor', project());
    q.loadedPrint = { pid: 'pPrint581', print: 'x' };
    q.docTooNew = true;
    await ctrl.leave();
    eq('#581: left without the right to send – not told apart by the loaded content', q.loadedPrint, null);
    q.docTooNew = false;
    await open('editor', project());
    q.loadedPrint = { pid: 'pPrint581', print: 'x' };
    q.applyRemote(clone(local));
    eq('#581: a colleague’s change shown – nor then', q.loadedPrint, null);
    await ctrl.leave();
  }

  // #720: the tab hidden or closed – what waits its 150 ms goes out in that very step; stored once the queue has it
  {
    const { s, localWrites } = await open('editor', project());
    priv.info = { pid: 'pLast720', title: 'Kolegův', role: 'editor', link: 'off', local: false, ownerName: 'A' };
    let queue = false; // whether its edits go through the device's queue, as a cloud session's do
    Object.defineProperty(s, 'queued', { get: () => queue });
    const before = localWrites();
    editorBlocks = [...editorBlocks, { id: 'posledni', type: 'action', text: 'poslední slovo' }] as typeof editorBlocks;
    local.blocks = editorBlocks;
    ctrl.changed();
    const waits = localWrites() - before;
    queue = true;
    const early = ctrl.guestStored;
    queue = false;
    ctrl.sendNow();
    queue = true;
    eq('#720: an edit still waiting: not stored; sent at once when asked', [waits, early, localWrites() > before, ctrl.guestStored], [0, false, true, true]);
    queue = false;
    const n = localWrites();
    ctrl.sendNow();
    eq('#720: … nothing waiting: nothing sent', localWrites() - n, 0);
    await ctrl.leave();
  }

  // c) #560 point 4: an accepted Správce opens the Sharing dialog from the menu; an editor does not have it.
  {
    await open('editor', project());
    const info = { pid: 'PADMIN560', title: 'Kolegův', role: 'editor', link: 'off', local: false, ownerName: 'A', people: [], member: 'admin' };
    priv.info = info;
    const labels = () => ctrl.shareMenuItems().map((i) => i.label);
    eq('#560 4: a Správce has „Sdílení…“ in the menu', labels().includes('Sdílení…'), true);
    priv.info = { ...info, member: 'editor' };
    eq('#560 4: an editor does not', labels().includes('Sdílení…'), false);
    // Made a Správce while the project is open (the team's listener tells): the menu follows at once.
    (priv.events() as unknown as { member(m: string): void }).member('admin');
    eq('#560 4: made a Správce while open – „Sdílení…“ at once', labels().includes('Sdílení…'), true);
    await ctrl.leave();
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
