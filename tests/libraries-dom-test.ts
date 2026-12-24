// Project libraries in a DOM (D-164, issue #368): the Hub's panel „Knihovny projektů“, a network folder's
// „Přidat jako knihovnu“ (what it says, disabled while the dialog is open, the lists read again) and a
// network folder that is a library listed once; Nastavení → „Knihovny projektů“ (the list, „teď nedostupná“,
// Odebrat, Přidat složku…). The real ProjectsHub and librarySection with a fake host and a fake app command.
import { settle, win } from './dom-setup';
import 'fake-indexeddb/auto';
import type { CloudController } from '../src/cloud/controller';
import type { HubHost } from '../src/hub';
import type { FolderPickIO } from '../src/local/access';
import type { LocalProject, ProjectStore } from '../src/store';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// The app's commands (library_list / library_add / library_remove), answered by the test.
const invoked: string[] = [];
let appLibs: { path: string; available: boolean }[] = [
  { path: 'D:\\Knihovna', available: true },
  { path: 'E:\\Odpojená', available: false },
];
const appInvoke = async (cmd: string, args?: Record<string, unknown>) => {
  invoked.push(`${cmd} ${JSON.stringify(args ?? {})}`);
  if (cmd === 'library_list') return appLibs;
  if (cmd === 'library_remove') {
    appLibs = appLibs.filter((l) => l.path !== args?.path);
    return appLibs;
  }
  if (cmd === 'library_add') {
    const added = !appLibs.some((l) => l.path === args?.path);
    if (added) appLibs = [...appLibs, { path: String(args?.path), available: true }];
    return { added, list: appLibs };
  }
  throw new Error(`unexpected ${cmd}`);
};
for (const o of [globalThis, win] as unknown as Record<string, unknown>[]) o.__TAURI_INTERNALS__ = { invoke: appInvoke };

localStorage.setItem('aidraft.networkDirs', JSON.stringify(['\\\\nas\\Film', '\\\\nas\\Zamčená']));
const { ProjectsHub } = await import('../src/hub');
const { librarySection } = await import('../src/libraryview');

const T = Date.parse('2026-12-01T10:00:00.000Z');
const proj = (name: string, dir: string): LocalProject => ({ name, dir, file: `${name}.aidraft.json`, modified: T });
/** The Hub's library folders (what host.libraries answers). */
let hubLibs = ['D:\\Knihovna'];
const store = {
  loc: { kind: 'none' },
  listLocal: async (d?: string) => {
    if (d === undefined) return [];
    if (d === 'D:\\Knihovna') return [proj('Alfa', 'D:\\Knihovna\\Alfa')];
    if (d === '\\\\nas\\Film') return [proj('Beta', '\\\\nas\\Film\\Beta')];
    // Locked until it is a library (the app grants a library's folder).
    if (d === '\\\\nas\\Zamčená') {
      if (!hubLibs.includes(d)) throw { kind: 'forbidden', scope: true };
      return [proj('Gama', '\\\\nas\\Zamčená\\Gama')];
    }
    return [];
  },
} as unknown as ProjectStore;
const cloud = {
  configured: false,
  user: null,
  hasDrive: false,
  subscribe: () => () => undefined,
  signInInteractive: async () => undefined,
  listShared: async () => [],
  listRescued: async () => [],
  discardRescued: async () => undefined,
} as unknown as CloudController;
const none = async () => null;
/** What „Přidat jako knihovnu“ answers next (a promise the test resolves, or a value). */
let addAnswer: () => Promise<'added' | 'already' | null> = async () => null;
const addCalls: string[] = [];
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
  recent: () => [],
  forgetRecent: () => undefined,
  isDesktop: () => true,
  confirmFolder: async () => false,
  libraries: async () => hubLibs,
  addLibrary: async (d) => {
    addCalls.push(d);
    return addAnswer();
  },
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
};

const hub = new ProjectsHub(host);
await hub.show();
await settle();
/** Panel heading → its project titles (the locked folder's card included). */
const panels = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>('#hub .hub-continue')].map((p) => [
      p.querySelector('h2')!.textContent,
      [...p.querySelectorAll<HTMLElement>('.hub-grid > * .hub-title, .hub-grid > .hub-title')].map((t) => t.textContent),
    ]),
  );
const locked = () => document.querySelector<HTMLElement>('#hub .hub-locked');
const libBtn = () => [...(locked()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent === 'Přidat jako knihovnu') ?? null;
const lockedSay = () => locked()?.querySelector('[role=status]')?.textContent ?? null;

// ---- the panels
{
  const p = panels();
  eq('the library panel: its projects', p['Knihovny projektů'], ['Alfa']);
  eq('the network panel: the locked folder and the network project', p['Na síti'], ['Zamčená', 'Beta']);
  eq('the locked folder: Potvrdit přístup and Přidat jako knihovnu', [...locked()!.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-label')]), [
    ['Potvrdit přístup', 'Potvrdit přístup ke složce \\\\nas\\Zamčená'],
    ['Přidat jako knihovnu', 'Přidat jako knihovnu – složka \\\\nas\\Zamčená'],
  ]);
}

// ---- „Přidat jako knihovnu“: what each answer says
{
  let release!: (r: 'already') => void;
  addAnswer = () => new Promise((r) => (release = r));
  libBtn()!.click();
  await settle();
  eq('the dialog open: the button disabled, the folder asked for', [libBtn()!.disabled, addCalls], [true, ['\\\\nas\\Zamčená']]);
  release('already');
  await settle();
  eq('already a library: said so, the button enabled again', [lockedSay(), libBtn()!.disabled], ['Složka už mezi knihovnami projektů je.', false]);
  addAnswer = async () => {
    throw new Error('Plno');
  };
  libBtn()!.click();
  await settle();
  eq('failed: the reason', lockedSay(), 'Složka se mezi knihovny nepřidala: Plno');
  addAnswer = async () => null;
  libBtn()!.click();
  await settle();
  eq('cancelled: nothing said', lockedSay(), '');
  addAnswer = async () => {
    hubLibs = [...hubLibs, '\\\\nas\\Zamčená'];
    return 'added';
  };
  libBtn()!.click();
  await settle();
  eq('added: the lists read again – its projects in the library panel, no locked card', [panels()['Knihovny projektů'], locked()], [['Alfa', 'Gama'], null]);
}

// ---- a network folder that is a library: its projects listed once
{
  hubLibs = [...hubLibs, '\\\\nas\\Film'];
  await hub.show(false);
  await settle();
  const p = panels();
  eq('a network folder added as a library: its project only in the library panel', [[...p['Knihovny projektů']].sort(), p['Na síti']], [['Alfa', 'Beta', 'Gama'], []]);
}
// A library at \\nas\Fil does not hold \\nas\Film's projects (a separator boundary).
{
  hubLibs = ['\\\\nas\\Fil'];
  await hub.show(false);
  await settle();
  eq('a library at …\\Fil: …\\Film still a network folder', panels()['Na síti'], ['Zamčená', 'Beta']);
}

// ---- Nastavení → Knihovny projektů
{
  const io: FolderPickIO = {
    pick: async () => ({ path: 'F:\\Nová', real: 'F:\\Nová' }),
    grant: async () => undefined,
    refs: async () => ({ home: 'C:\\Users\\jana', appData: [] }),
    warn: async () => 'cancel',
    unsupported: async () => undefined,
  };
  let changed = 0;
  const sec = librarySection({ io, changed: () => void changed++, errMsg: (e) => (e instanceof Error ? e.message : String(e)) });
  const el = sec.build();
  document.body.append(el);
  sec.refresh?.();
  await settle(20);
  const items = () => [...el.querySelectorAll<HTMLElement>('li.set-lib')].map((li) => li.textContent);
  const status = () => el.querySelector('p.small:last-child')!.textContent;
  eq('the heading', el.querySelector('h3')?.textContent, 'Knihovny projektů');
  eq('the list, a folder not there now marked', items(), ['D:\\KnihovnaOdebrat', 'E:\\Odpojenáteď nedostupnáOdebrat']);
  eq('Odebrat names its folder', [...el.querySelectorAll('li.set-lib button')].map((b) => b.getAttribute('aria-label')), ['Odebrat knihovnu D:\\Knihovna', 'Odebrat knihovnu E:\\Odpojená']);
  (el.querySelector('li.set-lib button') as HTMLButtonElement).click();
  await settle(20);
  eq('Odebrat: the app asked, the list without it, the Hub told', [invoked.includes('library_remove {"path":"D:\\\\Knihovna"}'), items(), changed], [true, ['E:\\Odpojenáteď nedostupnáOdebrat'], 1]);
  eq('… and what stays until the app closes', /^Knihovna „Knihovna“ je odebraná\. Přístup k jejím souborům trvá do ukončení aplikace/.test(status() ?? ''), true);
  const add = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Přidat složku…')!;
  add.click();
  await settle(20);
  eq('Přidat složku…: the folder picked added, said, the Hub told', [items().length, status(), changed, add.disabled], [2, 'Knihovna „Nová“ je přidaná.', 2, false]);
  add.click();
  await settle(20);
  eq('the same folder again: said it is there already', [items().length, status(), changed], [2, 'Tato složka už mezi knihovnami je.', 3]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
