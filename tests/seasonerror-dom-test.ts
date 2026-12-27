// The dialog Série never shows the system's raw English error with the file's path (#500): an episode's
// or the season's file that can't be found says so in Czech (use Najít…), another read failure gives a
// short Czech reason; a new episode's file that can't be written too.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle, win } from './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// fake-indexeddb installs itself on the (happy-dom) window, Dexie looks on globalThis: there too (the device's places).
const fake = win as unknown as { indexedDB?: IDBFactory; IDBKeyRange?: typeof IDBKeyRange };
Object.assign(globalThis, { indexedDB: globalThis.indexedDB ?? fake.indexedDB, IDBKeyRange: globalThis.IDBKeyRange ?? fake.IDBKeyRange });
const { episodePlace, SeasonView, rememberEpisode, rememberSeason, unreadable } = await import('../src/seasonview');
const { newSeason } = await import('../src/season');
const { newProject } = await import('../src/types');
type Project = ReturnType<typeof newProject>;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const PATH = 'C:\\Users\\tester\\Documents\\AIDraft\\Hotel 2\\Hotel 2.json';
const raw = (code: number, words: string) => `failed to open file at path: ${PATH} with error: ${words} (os error ${code})`;
/** No English, no os error, no path. */
const clean = (t: string) => !/failed to|os error|tester|AIDraft|[A-Z]:\\/i.test(t);

const said: string[] = [];
let placeNow = 'local:serie-v-testu';
let onConfirm: (() => void) | null = null;
/** Is what makes and records the episodes known to whatever closes the window (#765)? */
let known = false;
const wasKnown: boolean[] = [];
const view = (project: Project, readKey: (key: string) => Promise<string>, createNear?: () => Promise<{ key: string } | { error: string }>) => {
  const v = new SeasonView({
    project: () => project,
    shown: () => project,
    locKey: () => placeNow,
    refused: () => false,
    readKey,
    openKey: async () => false,
    pickFile: async () => null,
    createNear: (createNear && (() => (wasKnown.push(known), createNear()))) ?? (async () => ({ error: 'v testu není' })),
    during: async (run) => {
      known = true;
      await run().finally(() => (known = false));
    },
    apply: () => void wasKnown.push(known),
    showBeat: () => {},
    author: () => '',
    say: (t) => void said.push(t),
    confirm: async () => (onConfirm?.(), !!createNear),
  });
  document.body.append(v.el);
  return v;
};

// ---- a season: one episode's file moved away (os error 3), another not readable (os error 5)
{
  const p = newSeason('Hotel', 3);
  const sid = p.season!.id;
  const [a, b] = p.beatBoard.acts;
  p.season!.eps[a.id] = 1;
  p.season!.eps[b.id] = 1;
  await rememberEpisode(sid, a.id, 'local:epizoda-a');
  await rememberEpisode(sid, b.id, 'local:epizoda-b');
  eq('the places are remembered on this device', await episodePlace(sid, a.id), 'local:epizoda-a');
  const season = view(p, async (key) => {
    if (key === 'local:epizoda-a') throw raw(3, 'Systém nemůže nalézt uvedenou cestu.');
    throw new Error(raw(5, 'Přístup byl odepřen.'));
  });
  await season.open();
  await season.exchangeNow(true);
  await settle();
  const states = [...season.el.querySelectorAll('.ssn-ep .ssn-state')].map((e) => e.textContent ?? '');
  eq('missing episode file: Czech, points to Najít…', states[0], 'Nejde přečíst: soubor nebyl nalezen – použijte Najít…');
  eq('unreadable episode file: a short Czech reason', states[1], 'Nejde přečíst: přístup k souboru byl odepřen');
  eq('an episode without a script stays as it was', states[2], 'Bez scénáře');
  eq('no English, no os error, no path anywhere in the dialog', clean(season.el.textContent ?? ''), true);
  eq('the dialog still offers Najít… for both', season.el.querySelectorAll('.ssn-ep button').length >= 4, true);
  season.el.remove();
}

// ---- an episode: its season's file can't be found
{
  const p = newProject();
  p.episode = { sid: 'serie-1', eid: 'ep-1', name: 'Hotel', cards: {} };
  await rememberSeason('serie-1', 'local:serie-1');
  const ep = view(p, async () => {
    throw raw(2, 'Systém nemůže nalézt uvedený soubor.');
  });
  await ep.open();
  await ep.exchangeNow(true);
  await settle();
  eq('missing season file: Czech, points to Najít…', ep.el.querySelector('.ssn-this .ssn-state')?.textContent, 'Soubor série nejde přečíst: soubor nebyl nalezen – použijte Najít…');
  eq('no English, no os error, no path', clean(ep.el.textContent ?? '') && said.every(clean), true);
  ep.el.remove();
}

// ---- making episodes: a file that can't be written is told in Czech
{
  said.length = 0;
  const p = newSeason('Hotel', 1);
  const s = view(
    p,
    async () => {
      throw raw(3, 'x');
    },
    async () => {
      throw new Error(`failed to write file at path: ${PATH} with error: Disk je plný. (os error 112)`);
    },
  );
  await s.open();
  await s.createEpisodes();
  await settle();
  const all = [s.el.textContent ?? '', ...said].join('\n');
  eq('a failed write: the Czech reason, no English, no path', [/na disku není dost místa/.test(all), clean(all)], [true, true]);
  s.el.remove();
}

// Another project opened while the question is open (#575): no episode file is made next to it.
{
  let made = 0;
  const s = view(newSeason('Hotel', 2), async () => '', async () => (made++, { error: 'x' }));
  onConfirm = () => void (placeNow = 'local:jiny');
  await s.createEpisodes();
  eq('#575: another project while asking – no episode made', made, 0);
  onConfirm = null;
  placeNow = 'local:serie-v-testu';
  await s.createEpisodes();
  eq('… the same project – they are made', made, 2);
  s.el.remove();
}

eq('the reason of a missing file as the dialog says it; others unchanged', [unreadable('soubor nebo složka neexistuje'), unreadable('na místě je jiný soubor')], ['soubor nebyl nalezen – použijte Najít…', 'na místě je jiný soubor']);
eq('seasonview shows errors through errText', readFileSync('src/seasonview.ts', 'utf8').includes('const errMsg = errText;'), true);

eq('#765: closing the window waits for the episodes being made and noted in the season', [wasKnown.length > 0, wasKnown.every(Boolean)], [true, true]);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
