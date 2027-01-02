// The Hub in a DOM (#125, D-108): the section „Kopie z konfliktů v tomto zařízení“ – a project copy's
// card (Otevřít jako neuložený / Stáhnout / Zahodit confirmed in the card, „Zpět“ gives the focus back),
// an image's card (Náhled with aria-expanded), the download in two steps and its link expiring.
// The real ProjectsHub with a fake host. Also: src/ never imports happy-dom (test-only, D-108).
import { blockedRequests, focused, holdLongTimers, NO_NETWORK, settle, win } from './dom-setup';
import { resolveObjectURL } from 'node:buffer';
import 'fake-indexeddb/auto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CloudController } from '../src/cloud/controller';
import type { HubHost } from '../src/hub';
import type { BackupInfo } from '../src/local/backup';
import type { DeleteResult, DeviceCopy } from '../src/local/devicecopies';
import type { ProjectStore } from '../src/store';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ANCHOR_MS } = await import('../src/fileio');
const { ProjectsHub } = await import('../src/hub');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- happy-dom is for the tests only: nothing in src/ imports it
{
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|js|mjs)$/.test(f)) files.push(p);
    }
  };
  walk(join(process.cwd(), 'src'));
  eq('src/ is found (the check below never runs on nothing)', files.length > 50, true);
  eq('no file in src/ imports happy-dom', files.filter((f) => /happy-dom/.test(readFileSync(f, 'utf8'))), []);
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  // The shims in dom-setup.ts are for this version: an update has to look at them again.
  const hd = JSON.parse(readFileSync(join(process.cwd(), 'node_modules', 'happy-dom', 'package.json'), 'utf8')) as { version: string };
  eq('happy-dom is the version D-108 names (update = review the shims in dom-setup.ts)', [hd.version, pkg.devDependencies?.['happy-dom']], ['21.0.4', '21.0.4']);
  // Canary: happy-dom itself still rejects an escaped id selector – once it doesn't, drop the shim.
  // (The document's own querySelector – the shim is on Element only.)
  let rejects = false;
  try {
    (win.document as unknown as Document).querySelector('#dc-ccopy\\:\\~\\:local');
  } catch {
    rejects = true;
  }
  eq('the querySelector shim is still needed (happy-dom rejects an escaped ~ in #id)', rejects, true);
  eq('happy-dom only among devDependencies', ['happy-dom' in (pkg.dependencies ?? {}), 'happy-dom' in (pkg.devDependencies ?? {})], [false, true]);
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const timers = holdLongTimers(5000);
/** The kinds of the regions a message was said in, one for each time (announce.ts; not removed – long timers are held). */
const saidLines = (text: string) => [...document.querySelectorAll<HTMLElement>('[data-say] > div')].filter((x) => x.textContent === text).map((x) => x.parentElement!.dataset.say);
const AT = Date.parse('2026-12-01T10:00:00.000Z');
const copy: DeviceCopy = { kind: 'project', title: 'Film', at: AT, size: 2048, owners: null, key: 'ccopy:~:local:abc', updatedAt: 7 };
const image: DeviceCopy = { kind: 'image', title: 'Film', at: AT, size: 70, owners: null, key: 'cimg:mcImg:h1', updatedAt: 9 };
// The image first: the copy's card is then not the section's first (the focus is looked up by its card).
let kept: DeviceCopy[] = [image, copy];
const contents: Record<string, string> = { [copy.key]: '{"blocks":[]}', [image.key]: PNG };
const calls: string[] = [];

const cloud = {
  configured: false,
  user: null,
  hasDrive: false,
  subscribe: () => () => undefined,
  signInInteractive: async () => undefined,
  explainNoCloud: () => void calls.push('explain'),
  listShared: async () => [],
  listRescued: async () => [],
  discardRescued: async () => undefined,
} as unknown as CloudController;
const store = { loc: { kind: 'memory' }, listLocal: async () => [] } as unknown as ProjectStore;
const none = async () => null;
let currentProject: { name: string; where: string } | null = null;
let continued = 0;
let deleteResult: DeleteResult = 'deleted';
let deleteGate: Promise<void> | null = null;
const host: HubHost = {
  cloud,
  store,
  current: () => currentProject,
  continueCurrent: () => void continued++,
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
  isDesktop: () => false,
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
  deviceCopies: async () => kept,
  readDeviceCopy: async (key) => contents[key] ?? null,
  openDeviceCopy: async (key) => {
    calls.push(`open ${key}`);
    return 'Kopie je otevřená jako neuložený projekt.';
  },
  deleteDeviceCopy: async (key, at): Promise<DeleteResult> => {
    calls.push(`delete ${key} ${at}`);
    if (deleteGate) await deleteGate;
    if (deleteResult === 'deleted') kept = kept.filter((d) => d.key !== key);
    return deleteResult;
  },
};

const hub = new ProjectsHub(host);
await hub.show();
await settle();
const section = () => document.querySelector<HTMLElement>('section.hub-recovery[aria-labelledby="hub-dcopy-h"]');
const card = (d: DeviceCopy) => document.getElementById(`dc-${d.key}`)?.closest<HTMLElement>('.hub-backup') ?? null;
const texts = (el: Element | null, sel: string) => [...(el?.querySelectorAll<HTMLElement>(sel) ?? [])].map((b) => b.textContent!.trim());

// ---- the section and its cards
{
  eq('the section is shown, with its heading', section()?.querySelector('h2')?.textContent, 'Kopie z konfliktů v tomto zařízení');
  eq('… on the web it warns that the browser may delete the data', /Safari po 7 dnech/.test(section()?.textContent ?? ''), true);
  eq('a card per kept version', texts(section(), '.hub-backup .hub-title'), ['Film', 'Film']);
  eq('project copy: its actions', texts(card(copy), '.hub-backup-actions .btn'), ['Otevřít jako neuložený', 'Stáhnout', 'Zahodit']);
  eq('… labelled with what and which project', [...card(copy)!.querySelectorAll('.hub-backup-actions .btn')].map((b) => b.getAttribute('aria-label')), ['Otevřít kopii jako neuložený projekt: Film', 'Stáhnout: kopie projektu – Film', 'Zahodit: kopie projektu – Film']);
  eq('image: Náhled first, collapsed', [texts(card(image), '.hub-backup-actions .btn'), card(image)!.querySelector('.btn.primary')?.getAttribute('aria-expanded')], [['Náhled', 'Stáhnout', 'Zahodit'], 'false']);
}

// ---- Náhled: shown on demand, aria-expanded says so
{
  const b = card(image)!.querySelector<HTMLButtonElement>('.btn.primary')!;
  b.click();
  await settle();
  const img = card(image)!.querySelector<HTMLImageElement>('.hub-dthumb');
  eq('preview: the image shown, aria-expanded true', [img?.getAttribute('src') === PNG, img?.alt, b.getAttribute('aria-expanded')], [true, 'druhá verze obrázku – Film', 'true']);
  b.click();
  await settle();
  eq('preview again: hidden, aria-expanded false', [card(image)!.querySelector('.hub-dthumb'), b.getAttribute('aria-expanded')], [null, 'false']);
}

// ---- Stáhnout in two steps; the link expires
{
  const c = card(copy)!;
  const b = [...c.querySelectorAll<HTMLButtonElement>('.hub-backup-actions .btn')].find((x) => x.textContent === 'Stáhnout')!;
  b.click();
  await settle();
  const a = c.querySelector<HTMLAnchorElement>('.hub-backup-actions a');
  eq('download step 1: a link „Uložit soubor“ in place of the button', [a?.textContent, a?.getAttribute('download'), texts(c, '.hub-backup-actions .btn')], ['Uložit soubor (13 B)', 'Film.aidraft.json', ['Otevřít jako neuložený', 'Uložit soubor (13 B)', 'Zahodit']]);
  eq('… the file is the kept copy', await resolveObjectURL(a!.href)?.text(), '{"blocks":[]}');
  eq('… the link has the focus, said in the card', [focused().startsWith('a.btn "Uložit soubor'), c.querySelector('.hub-dl-msg')?.textContent], [true, 'Soubor je připravený. Klikněte na Uložit soubor.']);
  eq('… it expires after ANCHOR_MS', timers.held().includes(ANCHOR_MS), true);
  timers.runHeld();
  eq('expired: the button is back and focused, said', [c.querySelector('.hub-backup-actions a'), focused(), c.querySelector('.hub-dl-msg')?.textContent], [null, 'button.btn "Stáhnout"', 'Odkaz na soubor vypršel – připravte ho znovu tlačítkem Stáhnout.']);
  // Expiring while the focus is elsewhere: the button comes back, the focus stays where it is.
  b.click();
  await settle();
  const other = c.querySelector<HTMLButtonElement>('.hub-discard')!;
  other.focus();
  timers.runHeld();
  eq('expired with the focus elsewhere: the button back, the focus not taken', [!!c.querySelector('.hub-backup-actions a'), c.contains(b), focused()], [false, true, 'button.btn.hub-discard "Zahodit"']);
}

// ---- Otevřít jako neuložený: the host's message stays in the card
{
  card(copy)!.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  await settle();
  eq('open: asked for that copy', calls.filter((x) => x.startsWith('open')), [`open ${copy.key}`]);
  await settle(80);
  eq('… said once to screen readers, politely (#598)', saidLines('Kopie je otevřená jako neuložený projekt.'), ['polite']);
  eq('… its message in the card, the card’s first action focused', [card(copy)?.querySelector('.hub-error')?.textContent, focused()], ['Kopie je otevřená jako neuložený projekt.', 'button.btn.primary "Otevřít jako neuložený"']);
}

// ---- Zahodit: asked in the card, „Zpět“ (the safe choice) focused; Zpět gives the focus back
{
  const disc = () => card(copy)!.querySelector<HTMLButtonElement>('.hub-backup-actions .hub-discard')!;
  disc().click();
  const ask = card(copy)!.querySelector<HTMLElement>('.hub-backup-confirm');
  eq('discard: the question replaces the buttons', [!!ask, ask?.getAttribute('role'), texts(ask, '.btn'), card(copy)!.querySelector('.hub-backup-actions:not(.hub-backup-confirm)')], [true, 'group', ['Zahodit', 'Zpět'], null]);
  eq('… says what is lost', /Zahodit kopii projektu „Film“ z tohoto zařízení\? Uvolní se 2 kB\./.test(ask?.querySelector('.hub-confirm-text')?.textContent ?? ''), true);
  eq('… „Zpět“ focused', focused(), 'button.btn "Zpět"');
  [...ask!.querySelectorAll<HTMLButtonElement>('.btn')].find((x) => x.textContent === 'Zpět')!.click();
  eq('Zpět: the buttons back, „Zahodit“ focused, nothing deleted', [!!card(copy)!.querySelector('.hub-backup-confirm'), focused(), calls.filter((x) => x.startsWith('delete'))], [false, 'button.btn.hub-discard "Zahodit"', []]);
  // Escape in the question = Zpět
  disc().click();
  card(copy)!.querySelector('.hub-backup-confirm')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  eq('Escape in the question = Zpět', [!!card(copy)!.querySelector('.hub-backup-confirm'), focused()], [false, 'button.btn.hub-discard "Zahodit"']);
  // Confirmed: only the version shown is deleted; the card goes, its message above the lists, focused
  disc().click();
  [...card(copy)!.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm .btn')].find((x) => x.textContent === 'Zahodit')!.click();
  await settle();
  eq('confirmed: the version shown deleted (its updatedAt)', calls.filter((x) => x.startsWith('delete')), [`delete ${copy.key} 7`]);
  const note = document.getElementById('hub-recovery-note');
  eq('… the card gone, the result above the lists, focused', [card(copy), note?.textContent, note?.getAttribute('role'), document.activeElement === note], [null, 'Zahozeno: kopie projektu – Film.', null, true]);
  await settle(80);
  eq('… read by the focus, not said again (#598)', saidLines('Zahozeno: kopie projektu – Film.'), []);
  eq('… the image card stays', texts(section(), '.hub-backup .hub-title'), ['Film']);
}

// ---- Náhled of a version that is gone / not an image: said in the card, never an empty image
{
  const prev = () => card(image)!.querySelector<HTMLButtonElement>('.btn.primary')!;
  const saved = contents[image.key];
  delete contents[image.key];
  prev().click();
  await settle();
  const miss = card(image)!.querySelector('.hub-dthumb-missing');
  eq('preview of a version that is gone: said (announce.ts), no image, expanded', [miss?.textContent, miss?.getAttribute('role') ?? null, card(image)!.querySelector('.hub-dthumb'), prev().getAttribute('aria-expanded')], ['Uložená verze už tu není.', null, null, 'true']);
  prev().click();
  contents[image.key] = 'data:image/svg+xml;base64,PHN2Zy8+';
  prev().click();
  await settle();
  eq('preview of something that is not a raster image (SVG): not shown, said', [card(image)!.querySelector('.hub-dthumb-missing')?.textContent, card(image)!.querySelector('.hub-dthumb')], ['Obrázek nejde zobrazit (není to podporovaný obrázek).', null]);
  prev().click();
  contents[image.key] = saved;
}

// ---- Escape in the question with a project open: only „Zpět“, never back to the project
{
  currentProject = { name: 'Film', where: 'local' };
  card(image)!.querySelector<HTMLButtonElement>('.hub-discard')!.click();
  card(image)!.querySelector('.hub-backup-confirm')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  eq('Escape in the question (project open): the question closed, the Hub stays', [!!card(image)!.querySelector('.hub-backup-confirm'), continued, focused()], [false, 0, 'button.btn.hub-discard "Zahodit"']);
  // The same key elsewhere in the Hub goes back to the project (so the check above can fail).
  card(image)!.querySelector('.hub-discard')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  eq('… Escape elsewhere in the Hub goes back to the open project', continued, 1);
  currentProject = null;
}

// ---- Zahodit that removes nothing (changed meanwhile): the card stays with why
{
  deleteResult = 'changed';
  card(image)!.querySelector<HTMLButtonElement>('.hub-discard')!.click();
  [...card(image)!.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm .btn')].find((x) => x.textContent === 'Zahodit')!.click();
  await settle();
  eq('discard refused (changed): the card stays, its message in the card', [!!card(image), card(image)?.querySelector('.hub-error')?.textContent], [true, 'Uložená verze se mezitím změnila – nic se nesmazalo.']);
  eq('… the card’s first action focused', focused(), 'button.btn.primary "Náhled"');
  deleteResult = 'deleted';
}

// ---- a double click while the deletion runs deletes once
{
  let release!: () => void;
  deleteGate = new Promise((r) => (release = r));
  const before = calls.filter((x) => x.startsWith('delete')).length;
  card(image)!.querySelector<HTMLButtonElement>('.hub-discard')!.click();
  const yes = [...card(image)!.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm .btn')].find((x) => x.textContent === 'Zahodit')!;
  yes.click();
  yes.click();
  await settle();
  eq('while it runs: the card’s buttons disabled', [...card(image)!.querySelectorAll<HTMLButtonElement>('.btn')].every((b) => b.disabled), true);
  release();
  deleteGate = null;
  await settle();
  eq('double click: deleted once', calls.filter((x) => x.startsWith('delete')).length - before, 1);
  eq('… the section gone with its last card', section(), null);
}

// ---- no request leaves a DOM test (the window's fetch refuses unless a suite fakes it)
eq('window.fetch refuses the network (our refusal, not a failed lookup)', await (win as unknown as Window).fetch('https://example.invalid/').then(() => 'sent', (e: Error) => e.message), NO_NETWORK);
{
  const G = globalThis as unknown as Record<string, unknown>;
  const W = win as unknown as Record<string, unknown>;
  eq('no XMLHttpRequest / WebSocket / EventSource, neither in the window nor globally', [W.XMLHttpRequest, W.WebSocket, W.EventSource, G.XMLHttpRequest, G.WebSocket, G.EventSource].map((x) => typeof x), Array(6).fill('undefined'));
  // What happy-dom would send itself (here a preload of a fetch) is refused by its interceptor, never sent.
  const link = win.document.createElement('link');
  link.setAttribute('rel', 'preload');
  link.setAttribute('as', 'fetch');
  link.setAttribute('href', 'https://example.invalid/preload');
  win.document.head.append(link);
  await settle(20);
  eq('happy-dom’s own requests are refused by the interceptor', blockedRequests.some((r) => r.includes('example.invalid/preload')), true);
}

{
  // #218: unsent changes refused as too large – their own heading and explanation; with a damaged file
  // too, both explained and each card says its reason
  type U = Awaited<ReturnType<HubHost['unsentDamaged']>>[number];
  const un = (fileId: string, why: 'damaged' | 'large'): U => ({
    fileId, title: `P ${fileId}`, at: Date.UTC(2026, 11, 17), count: 1, content: '{"blocks":[]}', why, shared: false,
    token: { uid: 'uT', fileId, seqs: [1], copy: null, why },
  });
  const show = async (list: U[]) => {
    host.unsentDamaged = async () => list;
    await hub.show();
    await settle();
    const sec = document.querySelector<HTMLElement>('section[aria-labelledby="hub-unsent-h"]');
    return {
      head: document.getElementById('hub-unsent-h')?.textContent,
      leads: [...(sec?.querySelectorAll('.hub-recovery-lead') ?? [])].map((p) => /200 MB/.test(p.textContent!) ? 'large' : /poškozen|nepoškozen/.test(p.textContent!) ? 'damaged' : '?'),
      reasons: [...(sec?.querySelectorAll('.hub-backup-body > .muted.small:not(.hub-path)') ?? [])].map((x) => x.textContent),
      // The card's actions are a shared list (D-138): these, in this order, per card.
      buttons: texts(sec, '.hub-backup-actions button').filter((t) => ['Otevřít jako neuložený', 'Stáhnout', 'Zahodit'].includes(t ?? '')),
    };
  };
  eq('#218 Hub: only too large -> its heading, its explanation, no reason per card, open/download/discard', await show([un('a', 'large')]), {
    head: 'Neodeslané změny – projekt je větší než 200 MB', leads: ['large'], reasons: [], buttons: ['Otevřít jako neuložený', 'Stáhnout', 'Zahodit'],
  });
  const dOnly = await show([un('b', 'damaged')]);
  eq('#218 Hub: only damaged -> as before (#78): its heading, its explanation, no reason per card', [dOnly.head, dOnly.leads, dOnly.reasons], ['Neodeslané změny – soubor na Disku je poškozený', ['damaged'], []]);
  eq('#218 Hub: both -> a common heading, both explained, each card its reason', await show([un('a', 'large'), un('b', 'damaged')]), {
    head: 'Neodeslané změny projektů z Google Disku', leads: ['damaged', 'large'], reasons: ['Větší než 200 MB.', 'Soubor na Disku je poškozený.'],
    buttons: ['Otevřít jako neuložený', 'Stáhnout', 'Zahodit', 'Otevřít jako neuložený', 'Stáhnout', 'Zahodit'],
  });
  host.unsentDamaged = async () => [];
}

// Shared with me by e-mail (D-183): the role said on the card; a person listed by e-mail opens it even with
// the link off; without a role or a link it can't be opened.
{
  const sh = (id: string, link: string, member: string | null) => ({ id, title: `S ${id}`, owner: 'u2', ownerName: 'Kolega', link, updatedAt: 1, people: [], member });
  (cloud as unknown as { listShared: () => Promise<unknown[]> }).listShared = async () => [sh('m1', 'off', 'viewer'), sh('m2', 'off', 'admin'), sh('m3', 'off', null), sh('m4', 'view', 'editor')];
  await hub.show();
  const cards = [...document.querySelectorAll<HTMLElement>('.hub-card.shared')].filter((c) => c.querySelector('.hub-title')!.textContent!.startsWith('S m'));
  eq('D-183 Hub: shared cards say the role and open by it', cards.map((c) => [c.querySelector('.hub-title')!.textContent, c.querySelector('.hub-path')!.textContent, c.querySelector<HTMLButtonElement>('.hub-open')!.disabled]), [
    ['S m1', 'sdílí Kolega · jen čtení', false],
    ['S m2', 'sdílí Kolega · správce', false],
    ['S m3', 'sdílí Kolega · sdílení vypnuto', true],
    ['S m4', 'sdílí Kolega · úpravy', false],
  ]);
  // #566: a search text left from before (it stays when the Hub is shown again) never hides a waiting invitation,
  // and „Sdíleno se mnou“ says nothing matches instead of disappearing.
  {
    const c = cloud as unknown as { listInvites: () => Promise<unknown[]>; online: boolean };
    const listInvites = c.listInvites;
    c.listInvites = async () => [{ pid: 'pSearch', title: 'Pozvaný film', from: 'ota@example.com', at: AT }];
    c.online = true;
    await hub.show();
    const search = document.querySelector<HTMLInputElement>('.hub-search')!;
    search.value = 'nic takového';
    search.dispatchEvent(new Event('input'));
    hub.hide();
    await hub.show();
    const heads = () => [...document.querySelectorAll<HTMLElement>('.hub-lists h2')].map((x) => x.textContent);
    const sharedSec = () => [...document.querySelectorAll<HTMLElement>('.hub-section')].find((s) => s.querySelector('h2')?.textContent === 'Sdíleno se mnou');
    eq('#566: the search text stays when the Hub is shown again', document.querySelector<HTMLInputElement>('.hub-search')!.value, 'nic takového');
    eq('#566: a waiting invitation is never hidden by the search', [heads().includes('Pozvánky'), document.querySelector('.hub-invite .hub-title')?.textContent], [true, 'Pozvaný film']);
    eq('#566: „Sdíleno se mnou“ with no match – shown, says nothing was found', [sharedSec()?.querySelector('p.muted')?.textContent, sharedSec()?.querySelectorAll('.hub-card').length], ['Nic nenalezeno.', 0]);
    const s2 = document.querySelector<HTMLInputElement>('.hub-search')!;
    s2.value = 'S m2';
    s2.dispatchEvent(new Event('input'));
    eq('#566: a matching search – only its shared card', [...(sharedSec()?.querySelectorAll('.hub-title') ?? [])].map((t) => t.textContent), ['S m2']);
    s2.value = '';
    s2.dispatchEvent(new Event('input'));
    c.listInvites = listInvites;
  }
  (cloud as unknown as { listShared: () => Promise<unknown[]> }).listShared = async () => [];
}

// Invitations (D-191): only the title and who invites (verified e-mail); „Přijmout“ / „Odmítnout“ (asked in
// the card); offline nothing to press; an invitation no longer valid is said; the lists are read again.
{
  const c = cloud as unknown as { listInvites: () => Promise<unknown[]>; answerInvite: (pid: string, a: string) => Promise<void>; online: boolean };
  let waiting: unknown[] = [{ pid: 'pInv1', title: 'Smlouva', from: 'ota@example.com', at: AT }];
  const answered: string[] = [];
  let answerFails: Error | null = null;
  c.listInvites = async () => waiting;
  c.answerInvite = async (pid, a) => {
    answered.push(`${pid}:${a}`);
    if (answerFails) throw answerFails;
    waiting = [];
  };
  c.online = true;
  await hub.show();
  const sec = () => document.querySelector<HTMLElement>('.hub-invites');
  const card = () => document.querySelector<HTMLElement>('.hub-invite');
  const btns = () => [...(card()?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
  eq('D-191 Hub: the invitation – its title, who invites, two buttons', [sec()?.querySelector('h2')?.textContent, card()?.querySelector('.hub-title')?.textContent, card()?.querySelector('.hub-path')?.textContent?.startsWith('zve vás ota@example.com'), btns().map((b) => [b.textContent, b.disabled])], [
    'Pozvánky', 'Smlouva', true, [['Přijmout', false], ['Odmítnout', false]],
  ]);
  btns()[1].click();
  eq('D-191 Hub: „Odmítnout“ asks first (nothing answered yet)', [answered.length, card()?.querySelector('.hub-confirm-text')?.textContent?.startsWith('Odmítnout pozvánku do „Smlouva“')], [0, true]);
  [...card()!.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm button')].find((b) => b.textContent === 'Zpět')!.click();
  answerFails = Object.assign(new Error('Pozvánka už neplatí – vlastník ji mezitím odvolal nebo sdílení ukončil.'), { name: 'InviteGoneError' });
  btns()[0].click();
  await settle(30);
  eq('D-191 Hub: no longer valid – said, its card gone (#560 3)', [answered, card(), document.querySelector('.hub-invite-msg')?.textContent], [['pInv1:joined'], null, 'Pozvánka už neplatí – vlastník ji mezitím odvolal nebo sdílení ukončil.']);
  answerFails = null;
  await hub.show(); // a new visit (the invitation sent again)
  await settle(10); // its own focus (the next frame) first
  btns()[0].click();
  await settle(30);
  await settle(80);
  eq('#598 the answer said once, the focus at the heading above it', [saidLines('Projekt „Smlouva“ je mezi sdílenými (Sdíleno se mnou).'), document.activeElement === document.querySelector('.hub-invites h2')], [['polite'], true]);
  eq('D-191 Hub: accepted – the card gone, said', [answered.at(-1), card(), document.querySelector('.hub-invite-msg')?.textContent], ['pInv1:joined', null, 'Projekt „Smlouva“ je mezi sdílenými (Sdíleno se mnou).']);
  waiting = [{ pid: 'pInv2', title: 'Druhý', from: 'ota@example.com', at: AT }];
  c.online = false;
  await hub.show();
  eq('D-191 Hub: offline – nothing to press, the message of before gone', [btns().map((b) => b.disabled), document.querySelector('.hub-invite-msg')], [[true, true], null]);
  c.online = true;
  await hub.show();
  // #566 2: the connection lost while the card is shown – its buttons can't be pressed (and say why) at once,
  // the „Odmítnout“ of the question too; back online they can.
  {
    const answers = () => [...card()!.querySelectorAll<HTMLButtonElement>('.hub-answer')].map((b) => [b.textContent, b.disabled, !!b.title]);
    eq('#566 2: online – both answers can be pressed', answers(), [['Přijmout', false, false], ['Odmítnout', false, false]]);
    window.dispatchEvent(new Event('online')); // the app's connection state known as online first
    c.online = false;
    window.dispatchEvent(new Event('offline'));
    eq('#566 2: offline now – nothing to press, the reason in the tooltip', answers(), [['Přijmout', true, true], ['Odmítnout', true, true]]);
    btns()[1].click();
    eq('#566 2: offline – „Odmítnout“ asks nothing', card()!.querySelector('.hub-backup-confirm'), null);
    // The question asked online, the connection lost while it is shown: its „Odmítnout“ can't be pressed.
    c.online = true;
    window.dispatchEvent(new Event('online'));
    btns()[1].click();
    c.online = false;
    window.dispatchEvent(new Event('offline'));
    eq('#566 2: offline during the question – its „Odmítnout“ can’t be pressed', answers(), [['Odmítnout', true, true]]);
    [...card()!.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm button')].find((b) => b.textContent === 'Zpět')!.click();
    eq('#566 2: „Zpět“ offline – the card’s answers still can’t be pressed', answers(), [['Přijmout', true, true], ['Odmítnout', true, true]]);
    c.online = true;
    window.dispatchEvent(new Event('online'));
    await settle(10);
    eq('#566 2: back online – they can again', answers(), [['Přijmout', false, false], ['Odmítnout', false, false]]);
    eq('#566 2: nothing was answered meanwhile', answered.at(-1), 'pInv1:joined');
  }
  btns()[1].click();
  [...card()!.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm button')].find((b) => b.textContent === 'Odmítnout')!.click();
  await settle(30);
  eq('D-191 Hub: declined after asking', [answered.at(-1), card()], ['pInv2:declined', null]);
  // #560 3: the card goes as soon as the answer is confirmed – not only when the lists are read again (slow,
  // or a late list that still has it).
  {
    waiting = [{ pid: 'pInv3', title: 'Třetí', from: 'ota@example.com', at: AT }];
    await hub.show();
    const stale = [...waiting];
    let release!: () => void;
    c.listInvites = () => new Promise((r) => (release = () => r(stale)));
    btns()[0].click();
    await settle(30);
    eq('#560 3: accepted – the card gone at once, said', [answered.at(-1), card(), document.querySelector('.hub-invite-msg')?.textContent], ['pInv3:joined', null, 'Projekt „Třetí“ je mezi sdílenými (Sdíleno se mnou).']);
    release();
    await settle(30);
    eq('#560 3: a late list that still has it does not bring the card back', card(), null);
    c.listInvites = async () => waiting;
  }
  // #560 (Pozvánky): an invitation that arrives while the page is open shows when the window comes back to
  // the front – no new loading of the page; at most one read per 30 s.
  {
    waiting = [];
    await hub.show();
    eq('#560: no invitations – no section', sec(), null);
    let reads = 0;
    c.listInvites = async () => (reads++, waiting);
    waiting = [{ pid: 'pInv4', title: 'Čtvrtý', from: 'ota@example.com', at: AT }];
    (hub as unknown as { invitesReadAt: number }).invitesReadAt = 0;
    window.dispatchEvent(new Event('focus'));
    await settle(30);
    eq('#560: the window back in front – the new invitation shown', [reads, sec()?.querySelector('h2')?.textContent, card()?.querySelector('.hub-title')?.textContent], [1, 'Pozvánky', 'Čtvrtý']);
    window.dispatchEvent(new Event('focus'));
    await settle(30);
    eq('#560: … read again at most every 30 s', reads, 1);
    waiting = [];
  }
  waiting = [];
  c.listInvites = async () => [];
  // #560 5: a shared project that no longer opens (removed from its people): the lists are read again, so
  // its card does not stay.
  {
    const sh = (id: string) => ({ id, title: `R ${id}`, owner: 'u2', ownerName: 'Kolega', link: 'off', updatedAt: 1, people: [], member: 'viewer' });
    let listed = [sh('rm1')];
    (cloud as unknown as { listShared: () => Promise<unknown[]> }).listShared = async () => listed;
    await hub.show();
    const open = () => [...document.querySelectorAll<HTMLElement>('.hub-card.shared')].find((x) => x.querySelector('.hub-title')!.textContent === 'R rm1')?.querySelector<HTMLButtonElement>('.hub-open');
    listed = []; // removed meanwhile: the opening fails (host.openShared tells why), the hub stays
    open()!.click();
    await settle(30);
    eq('#560 5: the opening failed – the card of a project no longer shared is gone', open(), undefined);
    (cloud as unknown as { listShared: () => Promise<unknown[]> }).listShared = async () => [];
  }
  // „Opustit projekt…“ only on a project the account accepted (not one opened through a link).
  const sh = (id: string, member: string | null) => ({ id, title: `L ${id}`, owner: 'u2', ownerName: 'Kolega', ownerEmail: 'k@example.com', link: 'view', updatedAt: 1, people: [], member });
  (cloud as unknown as { listShared: () => Promise<unknown[]> }).listShared = async () => [sh('lm1', 'editor'), sh('lm2', null)];
  await hub.show();
  const more = (id: string) => [...document.querySelectorAll<HTMLElement>('.hub-card.shared')].find((x) => x.querySelector('.hub-title')!.textContent === `L ${id}`)?.querySelector('.hub-more')?.getAttribute('aria-label');
  eq('D-191 Hub: „⋯“ (Opustit projekt) only on an accepted project', [more('lm1'), more('lm2')], ['Další akce – L lm1', undefined]);
  // #796: the menu knows its button – kept off it in a low window, a second press closes it.
  const dots = document.querySelector<HTMLButtonElement>('.hub-card.shared .hub-more')!;
  eq('#796 Hub: „⋯“ announced as a menu button before its first menu', [dots.getAttribute('aria-haspopup'), dots.getAttribute('aria-expanded')], ['menu', 'false']);
  dots.click();
  eq('#796 Hub: „⋯“ opens the menu as its own button', [document.querySelectorAll('.ctx-menu').length, dots.getAttribute('aria-expanded')], [1, 'true']);
  dots.click();
  eq('#796 Hub: … the second press closes it', [document.querySelectorAll('.ctx-menu').length, dots.getAttribute('aria-expanded')], [0, 'false']);
  const onDrive = hub['driveCard']({ id: 'f796', name: 'TK.aidraft', modifiedTime: '2026-01-01T00:00:00Z' } as Parameters<(typeof hub)['driveCard']>[0]);
  document.body.append(onDrive);
  const its = onDrive.querySelector<HTMLButtonElement>('.hub-more')!;
  its.click();
  eq('#796 Hub: „⋯“ of a project on Drive too', [document.querySelectorAll('.ctx-menu').length, its.getAttribute('aria-expanded')], [1, 'true']);
  its.click();
  eq('#796 Hub: … closed by the second press', document.querySelectorAll('.ctx-menu').length, 0);
  onDrive.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
  eq('#796 Hub: … a right click on its card: a menu of no button', [document.querySelectorAll('.ctx-menu').length, its.getAttribute('aria-expanded')], [1, 'false']);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  onDrive.remove();
  (cloud as unknown as { listShared: () => Promise<unknown[]> }).listShared = async () => [];
}

{
  // #544: the new project's name typed, then a template chosen while the page is drawn again (its lists
  // loaded, the account changed): the name stays – the project is created with it (a season too).
  const made: string[][] = [];
  host.newProject = async (t, title, where) => void made.push([t, title, where]);
  await hub.show();
  await settle();
  const input = () => document.querySelector<HTMLInputElement>('.hub-new-title')!;
  input().focus();
  input().value = 'TK-serie';
  input().dispatchEvent(new Event('input'));
  input().setSelectionRange(2, 5);
  hub['render'](); // drawn again while typing
  eq('#544 drawn again while typing: the name, the focus and the selection kept', [input().value, document.activeElement === input(), input().selectionStart, input().selectionEnd], ['TK-serie', true, 2, 5]);
  document.querySelector<HTMLInputElement>('.hub-search')!.focus();
  hub['render'](); // drawn again while searching
  eq('#544 drawn again while searching: the focus not moved to the name', document.activeElement === input(), false);
  [...document.querySelectorAll<HTMLButtonElement>('.hub-template')].find((b) => b.querySelector('strong')?.textContent === 'Série (TV)')!.click();
  hub['render'](); // its lists loaded after the template was chosen
  eq('#544 drawn again after a template was chosen: the name and the template kept', [input().value, document.querySelector('.hub-template[aria-pressed="true"] strong')?.textContent], ['TK-serie', 'Série (TV)']);
  document.querySelector<HTMLFormElement>('form.hub-new')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  eq('#544 the season created with the name typed', made, [['series', 'TK-serie', 'local']]);
  hub.hide();
  await hub.show();
  eq('#544 the page left: the next new project starts with no name', input().value, '');
  host.newProject = async () => undefined;
}

// ---- #598: a message told from outside (a colleague's project closed on signing out, D-204)
{
  await hub.show();
  hub.tell('Projekt kolegy se zavřel.');
  hub.tell('Projekt kolegy se zavřel.');
  await settle(250);
  const note = document.getElementById('hub-recovery-note');
  eq('#598 told from outside: shown and said once, politely; the line itself is no live region', [note?.textContent, note?.getAttribute('role'), saidLines('Projekt kolegy se zavřel.')], ['Projekt kolegy se zavřel.', null, ['polite']]);
}

// ---- #656: a project this window could not open – „Pokračovat“ is that one, opened again with one button; #652
{
  hub.hide();
  const info = (id: string, o: Partial<BackupInfo> = {}): BackupInfo => ({ id, at: AT, title: 'Odesílaný', kind: 'drive', locKey: `drive:${id}`, fileName: 'Odesílaný', unsaved: false, guest: false, owner: null, elsewhere: false, here: false, recent: false, unopened: true, ...o });
  let list = [info('u1'), info('u2', { title: 'Jiná', unopened: undefined, unsaved: true })];
  const asked: string[] = [];
  host.backups = async () => list;
  host.restoreBackup = async (id) => (asked.push(id), 'Zatím to nejde.');
  const was = currentProject;
  currentProject = null;
  await hub.show();
  await settle();
  const again = () => document.querySelector<HTMLElement>('.hub-top .hub-again');
  const sec = () => document.getElementById('hub-recovery-h')?.closest('section') ?? null;
  eq('#656 „Pokračovat“ is the project that could not be opened', [texts(again(), '.hub-kicker'), texts(again(), '.hub-title'), texts(again(), '.hub-backup-actions .btn')], [['Pokračovat'], ['Odesílaný'], ['Zkusit otevřít znovu', 'Stáhnout', 'Zahodit']]);
  eq('#656 … not twice: the section has only the other backup', [sec()?.querySelector('h2')?.textContent, texts(sec(), '.hub-title')], ['Neuložené zálohy z jiných oken', ['Jiná']]);
  again()!.querySelector<HTMLButtonElement>('[data-act="restore"]')!.focus();
  again()!.querySelector<HTMLButtonElement>('[data-act="restore"]')!.click();
  await settle();
  eq('#656 the button opens that backup; not opened: why, the focus stays on it', [asked, texts(again(), '.hub-error'), (document.activeElement as HTMLElement).dataset.act, !!document.activeElement?.closest('.hub-again')], [['u1'], ['Zatím to nejde.'], 'restore', true]);
  // Unsaved work in it: may be discarded too; only its place known (#652): nothing to download
  list = [info('u1', { unsaved: true })];
  await hub['refreshBackups']();
  eq('#656 with unsaved work: all actions; the section is gone', [texts(again(), '.hub-backup-actions .btn'), sec()], [['Zkusit otevřít znovu', 'Stáhnout', 'Zahodit'], null]);
  eq('#656 … the focus stays on its button', !!document.activeElement?.closest('.hub-again'), true);
  list = [info('u1', { place: true })];
  await hub['refreshBackups']();
  eq('#652 only its place known: nothing to download', texts(again(), '.hub-backup-actions .btn'), ['Zkusit otevřít znovu', 'Zahodit']);
  // Another project open: that one is „Pokračovat“, the other among the backups
  currentProject = { name: 'Otevřený', where: 'Google Disk' };
  hub.hide();
  await hub.show();
  await settle();
  eq('#656 another project open: among the backups', [again(), texts(document.querySelector('.hub-continue'), '.hub-title'), sec()?.querySelector('h2')?.textContent, texts(sec(), '.hub-title')], [null, ['Otevřený'], 'Projekty k obnovení', ['Odesílaný']]);
  // A project whose file was gone when it was left (#841)
  {
    const before = list;
    list = [info('u3', { title: 'Zmizelý', kind: 'local', locKey: 'local:C:/x/Z.aidraft.json', fileName: 'Z.aidraft.json', unopened: undefined, unsaved: true, gone: true })];
    await hub['refreshBackups']();
    eq('#841 its file gone: among the unsaved backups, said why', [sec()?.querySelector('h2')?.textContent, texts(sec(), '.hub-badge'), /^Soubor projektu nebyl na svém místě/.test(texts(sec(), '.hub-elsewhere')[0] ?? ''), texts(sec(), '.hub-backup-actions .btn')], ['Neuložené zálohy z jiných oken', ['Soubor chybí'], true, ['Obnovit', 'Stáhnout', 'Zahodit']]);
    list = before;
    await hub['refreshBackups']();
  }
  // The sample shown at start: never „Pokračovat“ instead of it; back once there is nothing to open again
  host.sampleShown = () => true;
  hub.hide();
  await hub.show();
  await settle();
  const sample = () => document.querySelector<HTMLElement>('.hub-current')!.hidden;
  eq('#656 the sample shown: „Pokračovat“ is the project that could not be opened', [texts(again(), '.hub-title'), sample()], [['Odesílaný'], true]);
  // Slow lists (Drive, a network folder): „Pokračovat“ doesn't wait for them
  hub.hide();
  let go!: () => void;
  store.listLocal = () => new Promise((r) => (go = () => r([])));
  const shown = hub.show();
  await settle();
  eq('#656 the lists still being read: „Pokračovat“ is there already', [texts(again(), '.hub-title'), sample()], [['Odesílaný'], true]);
  again()!.querySelector<HTMLButtonElement>('[data-act="restore"]')!.focus();
  go();
  await shown;
  eq('#656 … the lists read: the focus stays on its button', [(document.activeElement as HTMLElement).dataset.act, !!document.activeElement?.closest('.hub-again')], ['restore', true]);
  // … and so does a question asked meanwhile
  hub.hide();
  const shown2 = hub.show();
  await settle();
  again()!.querySelector<HTMLButtonElement>('[data-act="discard"]')!.click();
  const back = document.activeElement;
  go();
  await shown2;
  eq('#656 … the lists read: the question stays, once, with its focus', [again()?.querySelectorAll('.hub-backup-confirm').length, document.querySelectorAll('.hub-again').length, !!back?.closest('.hub-again .hub-backup-confirm') && document.activeElement === back], [1, 1, true]);
  (back as HTMLButtonElement).click();
  // … and a file ready to be saved
  hub.hide();
  const download = host.downloadBackup;
  list = [info('u1', { unsaved: true })];
  host.downloadBackup = async () => ({ name: 'z.aidraft.json', content: '{}' });
  const shown3 = hub.show();
  await settle();
  again()!.querySelector<HTMLButtonElement>('[data-act="download"]')!.click();
  await settle();
  const link = again()!.querySelector('a[download]');
  go();
  await shown3;
  host.downloadBackup = download;
  eq('#656 … the lists read: the file ready to be saved stays, with its focus', [!!link, again()!.querySelector('a[download]') === link, document.activeElement === link], [true, true, true]);
  store.listLocal = async () => [];
  list = [];
  await hub['refreshBackups']();
  eq('#656 … gone: the sample again', [again(), sample()], [null, false]);
  host.sampleShown = undefined;
  currentProject = was;
  host.backups = async () => [];
  host.restoreBackup = none;
}

// ---- #672: a file ready to be saved („Uložit soubor“) stays when the lists are drawn again
{
  hub.hide();
  const C = cloud as unknown as { user: unknown; listShared: (ear: { told: (l: unknown[], why: string | null) => void }) => Promise<unknown[]> };
  const wasUser = C.user;
  const wasList = C.listShared;
  const wasProject = currentProject;
  currentProject = { name: 'Otevřený', where: 'Google Disk' };
  C.user = { uid: 'uH', name: 'Já', email: 'ja@example.com' };
  let late!: (l: unknown[]) => void;
  C.listShared = async (ear) => {
    late = (l) => ear.told(l, null);
    ear.told([], 'silent'); // the server hasn't answered: what the device remembers
    return [];
  };
  const sh = (id: string) => ({ id, title: `Pozdní ${id}`, owner: 'u2', ownerName: 'Kolega', link: 'view', updatedAt: 1, people: [], member: null });
  const old: DeviceCopy = { ...copy, key: 'ccopy:~:local:k672', title: 'Stažený' };
  kept = [old];
  contents[old.key] = '{"blocks":[1]}';
  await hub.show();
  await settle(30);
  const main = () => card(old)!.querySelector<HTMLElement>('.hub-backup-actions')!;
  const button = () => [...main().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Stáhnout');
  const link = () => main().querySelector<HTMLAnchorElement>('a[download]');
  button()!.focus();
  button()!.click();
  await settle();
  const a = link();
  late([sh('s1')]);
  await settle(30);
  const shown = () => texts(document.querySelector('.hub-lists'), '.hub-card.shared .hub-title').length;
  eq('#672 a late answer of the cloud: the link stays, with its focus and what was said', [!!a, shown(), link() === a, document.activeElement === a, card(old)!.querySelector('.hub-dl-msg')?.textContent, texts(card(old), '.hub-backup-actions .btn')], [true, 1, true, true, 'Soubor je připravený. Klikněte na Uložit soubor.', ['Otevřít jako neuložený', 'Uložit soubor (14 B)', 'Zahodit']]);
  document.querySelector<HTMLInputElement>('.hub-search')!.focus();
  late([sh('s1'), sh('s2')]);
  await settle(30);
  eq('#672 … the focus elsewhere: the link stays, the focus not taken', [shown(), link() === a, (document.activeElement as HTMLElement).className.includes('hub-search')], [2, true, true]);
  a?.focus();
  await hub['reload']();
  await settle(30);
  eq('#672 … the whole page read again: the same link, its focus', [link() === a, document.activeElement === a], [true, true]);
  // … expired after all that: the button again, in the card shown now.
  timers.runHeld();
  eq('#672 … expired: the button again, focused, said', [link(), document.activeElement === button(), card(old)!.querySelector('.hub-dl-msg')?.textContent], [null, true, 'Odkaz na soubor vypršel – připravte ho znovu tlačítkem Stáhnout.']);
  // The lists drawn while the file is being prepared.
  let ready!: () => void;
  const read = host.readDeviceCopy;
  host.readDeviceCopy = (key) => new Promise((r) => (ready = () => r(contents[key] ?? null)));
  button()!.click();
  const busy = button()!.disabled;
  hub['renderLists']();
  const still = button()!.disabled;
  ready();
  await settle();
  eq('#672 drawn while the file is prepared: it goes on, the link comes with the focus', [busy, still, !!link(), document.activeElement === link()], [true, true, true, true]);
  // … and the focus is in the search by then.
  timers.runHeld();
  button()!.click();
  const search = () => document.querySelector<HTMLInputElement>('.hub-search')!;
  search().focus();
  hub['renderLists']();
  ready();
  await settle();
  eq('#672 the file ready while the user types elsewhere: the link comes, the focus stays', [!!link(), document.activeElement === search()], [true, true]);
  host.readDeviceCopy = read;
  // „Zahodit“ asked and taken back: the same card; another content of the copy: a link of its own.
  main().querySelector<HTMLButtonElement>('.hub-discard')!.click();
  hub['redrawLists']();
  card(old)!.querySelector<HTMLButtonElement>('.hub-backup-confirm button:last-of-type')!.click();
  await settle(30);
  eq('#672 „Zahodit“, „Zpět“: the link is there', !!link(), true);
  const l0 = link();
  main().querySelector<HTMLButtonElement>('.hub-discard')!.click();
  hub['renderLists'](); // (searching)
  eq('#672 drawn again with „Zahodit“ asked: the question is over, the link is there', [link() === l0, !!card(old)!.querySelector('.hub-backup-confirm')], [true, false]);
  main().querySelector<HTMLButtonElement>('.hub-discard')!.click();
  timers.runHeld(); // the link expires behind the question
  card(old)!.querySelector<HTMLButtonElement>('.hub-backup-confirm button:last-of-type')!.click();
  eq('#672 expired behind the question: „Zpět“ shows the button, never a dead link', [link(), !!button(), card(old)!.querySelector('.hub-dl-msg')?.textContent], [null, true, '']);
  for (let i = 0; i < 5; i++) hub['renderLists']();
  eq('#672 the cards drawn before are let go', hub['downloads'].length, 1);
  button()!.click();
  await settle();
  kept = [{ ...old, updatedAt: 8 }];
  await hub['reload']();
  await settle(30);
  eq('#672 another version in the card: its own button, never the file of the earlier one', [link(), !!button()], [null, true]);
  // „Pokračovat“ (drawn apart from the lists)
  const wasDownload = host.downloadBackup;
  host.downloadBackup = async () => ({ name: 'z.aidraft.json', content: '{}' });
  const b1: BackupInfo = { id: 'k672', at: AT, title: 'Neotevřený', kind: 'drive', locKey: 'drive:k672', fileName: 'Neotevřený', unsaved: true, guest: false, owner: null, elsewhere: false, here: false, recent: false, unopened: true };
  let backups = [b1, { ...b1, id: 'k673', title: 'Jiná', unopened: undefined }];
  host.backups = async () => backups;
  currentProject = null;
  await hub.show();
  await settle(30);
  const cards = () => ['.hub-top .hub-again', '.hub-recovery .hub-backup'].map((s) => document.querySelector<HTMLElement>(s)!);
  for (const [i, name] of ['„Pokračovat“', 'a backup of another window'].entries()) {
    const c = () => cards()[i];
    c().querySelector<HTMLButtonElement>('[data-act="download"]')!.click();
    await settle();
    const l = c().querySelector('a[download]');
    late([sh(`t${i}`)]);
    await settle(30);
    const one = c().querySelector('a[download]') === l && document.activeElement === l;
    backups = backups.map((b, j) => (j === 1 - i ? { ...b, elsewhere: !b.elsewhere } : b));
    await hub['refreshBackups']();
    const two = c().querySelector('a[download]') === l && document.activeElement === l;
    await hub['reload']();
    await settle(30);
    eq(`#672 ${name}: the link and its focus stay too – a late answer, the backups read again, all read again`, [!!l, one, two, c().querySelector('a[download]') === l, document.activeElement === l], [true, true, true, true, true]);
  }
  {
    const c = () => cards()[0];
    backups = backups.map((b) => ({ ...b, elsewhere: false })); // („Zahodit“ asks)
    await hub['refreshBackups']();
    const l = c().querySelector('a[download]');
    c().querySelector<HTMLButtonElement>('[data-act="discard"]')!.click();
    await hub['reload']();
    await settle(30);
    const asked = !!c().querySelector('.hub-backup-confirm');
    c().querySelector<HTMLButtonElement>('.hub-backup-confirm button:last-of-type')!.click();
    await settle(30);
    const back = c().querySelector('a[download]') === l;
    hub['renderLists']();
    eq('#672 „Zahodit“ asked in „Pokračovat“ while all is read again, „Zpět“: the link is there and stays', [!!l, asked, back, c().querySelector('a[download]') === l], [true, true, true, true]);
    // … a file prepared only after a question was taken back.
    timers.runHeld();
    c().querySelector<HTMLButtonElement>('[data-act="discard"]')!.click();
    await hub['reload']();
    await settle(30);
    c().querySelector<HTMLButtonElement>('.hub-backup-confirm button:last-of-type')!.click();
    c().querySelector<HTMLButtonElement>('[data-act="download"]')!.click();
    await settle();
    const l2 = c().querySelector('a[download]');
    hub['renderLists']();
    eq('#672 … a file prepared after „Zpět“ stays too', [!!l2, c().querySelector('a[download]') === l2], [true, true]);
    // Its content changed: the card of now, never the earlier file; the focus stays in it.
    (l2 as HTMLElement).focus();
    backups = backups.map((b, j) => (j ? b : { ...b, at: AT + 60_000 }));
    await hub['reload']();
    await settle(30);
    eq('#672 „Pokračovat“ with another content: its own button, the focus in the card', [c().querySelector('a[download]'), !!c().querySelector('[data-act="download"]'), (document.activeElement as HTMLElement).dataset.act], [null, true, 'restore']);
    // … while „Zahodit“ is asked over a link: the question about the earlier content goes with it.
    c().querySelector<HTMLButtonElement>('[data-act="download"]')!.click();
    await settle();
    c().querySelector<HTMLButtonElement>('[data-act="discard"]')!.click();
    backups = backups.map((b, j) => (j ? b : { ...b, at: AT + 120_000 }));
    await hub['reload']();
    await settle(30);
    eq('#672 … also with „Zahodit“ asked', [c().querySelector('a[download], .hub-backup-confirm'), !!c().querySelector('[data-act="download"]'), !!document.activeElement?.closest('.hub-again')], [null, true, true]);
    // A time that is not known tells nothing about the content.
    backups = backups.map((b, j) => (j ? b : { ...b, at: 0 }));
    await hub['refreshBackups']();
    c().querySelector<HTMLButtonElement>('[data-act="download"]')!.click();
    await settle();
    hub['renderLists']();
    eq('#672 a backup of an unknown time: its own button after a redraw', [c().querySelector('a[download]'), !!c().querySelector('[data-act="download"]')], [null, true]);
  }
  // Unsent and discarded changes
  {
    const was = { u: host.unsentDamaged, d: host.droppedVersions, du: host.downloadUnsent, dd: host.downloadDropped };
    let at = AT;
    host.unsentDamaged = async () => [{ fileId: 'f672', title: 'Neodeslaný', at, count: 1, content: '{}', token: {}, why: 'damaged', shared: false }] as never;
    host.droppedVersions = async () => [{ key: 'k', fileId: 'f673', title: 'Zahozený', at }];
    host.downloadUnsent = host.downloadDropped = async () => ({ name: 'n.aidraft.json', content: '{}' });
    await hub['reload']();
    const links = () => ['un-f672', `dr-${at}-f673`].map((id) => document.getElementById(id)!.closest('.hub-backup')!.querySelector('a[download]'));
    for (const id of ['un-f672', `dr-${at}-f673`]) [...document.getElementById(id)!.closest('.hub-backup')!.querySelectorAll('button')].find((b) => b.textContent === 'Stáhnout')!.click();
    await settle();
    const before = links();
    await hub['reload']();
    const after = links();
    at += 1000;
    await hub['reload']();
    eq('#672 unsent and discarded changes: the links stay, another content has none', [before.every(Boolean), after.every((a, i) => a === before[i]), links()], [true, true, [null, null]]);
    [host.unsentDamaged, host.droppedVersions, host.downloadUnsent, host.downloadDropped] = [was.u, was.d, was.du, was.dd];
  }
  host.downloadBackup = wasDownload;
  host.backups = async () => [];
  C.user = wasUser;
  C.listShared = wasList;
  currentProject = wasProject;
  kept = [];
  hub.hide();
}

// ---- #683: the start is still opening the window's project – „Pokračovat“ is that one, never the sample
{
  type Opening = NonNullable<ReturnType<NonNullable<HubHost['opening']>>>;
  hub.hide();
  const was = currentProject;
  const saidLines = () => [...document.querySelectorAll('.sr-say [data-say] > div')].map((e) => e.textContent).filter((t) => t?.startsWith('Otevírá se'));
  const spoken = async () => (await new Promise((r) => setTimeout(r, 400)), await settle(), saidLines());
  let now: Opening | null = null;
  let sampleOn = true;
  let list: BackupInfo[] = [];
  let clicks = 0;
  const cont = host.continueCurrent;
  host.opening = () => now;
  host.sampleShown = () => sampleOn;
  host.backups = async () => list;
  host.continueCurrent = () => void clicks++;
  const set = (o: Opening | null) => ((now = o), hub.startChanged());
  const o = (x: Partial<Opening> = {}): Opening => ({ id: 'p1', title: 'Na Disku', kind: 'drive', fileName: 'Na Disku', guest: false, phase: 'opening', go: false, ...x });
  const top = () => document.querySelector<HTMLElement>('.hub-top .hub-again');
  const cur = () => document.querySelector<HTMLElement>('.hub-current');
  const why = () => texts(top(), '.hub-opening-why');
  currentProject = { name: 'Ukázkový scénář', where: 'Rozepsáno, zatím neuloženo' };
  now = o({ id: null, title: '', kind: 'memory', fileName: '', phase: 'finding' });
  let go!: () => void;
  store.listLocal = () => new Promise((r) => (go = () => r([])));
  const shown = hub.show();
  await settle();
  eq('#683 the last project not known yet: said so, the sample isn’t offered', [texts(top(), '.hub-title'), why(), cur()!.hidden], [['Poslední projekt'], ['Zjišťuji, co bylo naposledy otevřené…'], true]);
  now = o({ id: null, title: '', kind: 'memory', fileName: '', phase: 'finding', go: true });
  hub.startChanged();
  eq('#683 … chosen already then: no project is promised (there may be none)', why(), ['Zjišťuji, co bylo naposledy otevřené…']);
  now = { ...now, go: false };
  hub.startChanged();
  const first = top()!;
  first.querySelector<HTMLElement>('.btn')!.focus();
  set(o());
  eq('#683 being opened: its name, place and state', [texts(top(), '.hub-title'), texts(top(), '.hub-path'), why(), cur()!.hidden], [['Na Disku'], ['Google Disk: Na Disku'], ['Otevírá se…'], true]);
  set(o({ phase: 'sending' }));
  eq('#683 another window is sending it: said; the same card and focus', [why(), top() === first, document.activeElement === first.querySelector('.btn')], [['Čeká na odeslání v jiném okně…'], true, true]);
  // Pressed: the words change at once, the card and its button stay (its click isn't lost)
  first.querySelector<HTMLElement>('.btn')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  first.querySelector<HTMLElement>('.btn')!.click();
  set(o({ phase: 'sending', go: true }));
  eq('#683 „Pokračovat v psaní“ pressed: goes on by itself', [clicks, why(), first.querySelector('.btn')!.getAttribute('aria-disabled')], [1, ['Čeká na odeslání v jiném okně… Jakmile to půjde, ukáže se sám.'], 'true']);
  window.dispatchEvent(new Event('pointerup'));
  await new Promise((r) => setTimeout(r, 60));
  go();
  await shown;
  eq('#683 the lists read: the card and its focus stay', [texts(top(), '.hub-title'), cur()!.hidden, !!document.activeElement?.closest('.hub-opening')], [['Na Disku'], true, true]);
  await new Promise((r) => setTimeout(r, 750)); // later than the same words are taken for one event
  set(o({ go: true }));
  set(o({ phase: 'sending', go: true }));
  eq('#683 a screen reader hears it once', await spoken(), ['Otevírá se projekt „Na Disku“.']);
  eq('#683 … and once that it will be shown by itself', [...document.querySelectorAll('.sr-say [data-say] > div')].filter((e) => e.textContent === 'Projekt se ukáže, jakmile bude otevřený.').length, 1);
  // Open now: the project itself
  sampleOn = false;
  currentProject = { name: 'Na Disku', where: 'Google Disk' };
  set(null);
  eq('#683 open: „Pokračovat“ is the project, the focus on its button', [top(), texts(cur(), '.hub-title'), cur()!.hidden, !!document.activeElement?.closest('.hub-current')], [null, ['Na Disku'], false, true]);
  const reread = hub['reload']();
  await settle();
  go();
  await reread;
  store.listLocal = async () => [];
  eq('#683 … also once the lists are read again', !!document.activeElement?.closest('.hub-current'), true);
  // It failed: the sample never comes between, then as #656
  hub.hide();
  sampleOn = true;
  currentProject = { name: 'Ukázkový scénář', where: 'Rozepsáno, zatím neuloženo' };
  now = null;
  await hub.show();
  set(o({ id: 'p2' }));
  await settle();
  const failed: BackupInfo = { id: 'p2', at: AT, title: 'Na Disku', kind: 'drive', locKey: 'drive:p2', fileName: 'Na Disku', unsaved: false, guest: false, owner: null, elsewhere: false, here: false, recent: false, unopened: true };
  let read!: () => void;
  host.backups = () => new Promise((r) => (read = () => r(list)));
  list = [failed];
  const btnThen = top()!.querySelector<HTMLElement>('.btn')!;
  btnThen.focus();
  set(null);
  btnThen.click();
  document.querySelector('.hub')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  eq('#683 it failed: until the backups are read neither the sample nor a click on it', [cur()!.hidden, texts(top(), '.hub-title'), clicks], [true, ['Na Disku'], 1]);
  read();
  await settle();
  eq('#683 … then „Zkusit otevřít znovu“ with the focus', [texts(top(), '.hub-backup-actions .btn')[0], cur()!.hidden, (document.activeElement as HTMLElement).dataset.act, texts(top(), '.hub-badge')], ['Zkusit otevřít znovu', true, 'restore', ['Nepodařilo se otevřít']]);
  // It failed before the page was shown, the page read its own lists right then: never the sample, nothing said
  hub.hide();
  hub['backups'] = [];
  set(o({ id: 'p3', title: 'Skrytý' }));
  const reads: (() => void)[] = [];
  host.backups = () => new Promise((r) => reads.push(() => r(list)));
  list = [{ ...failed, id: 'p3', title: 'Skrytý' }];
  set(null);
  const shown3 = hub.show();
  await settle();
  const between = [cur()!.hidden, texts(top(), '.hub-title')];
  reads[0]();
  await settle();
  const after = [cur()!.hidden, texts(top(), '.hub-backup-actions .btn')[0]];
  for (const r of reads.slice(1)) r();
  await shown3;
  eq('#683 it failed just before the page was shown: the sample never comes between', [between, after, cur()!.hidden, texts(top(), '.hub-title')], [[true, ['Skrytý']], [true, 'Zkusit otevřít znovu'], true, ['Skrytý']]);
  eq('#683 … and it isn’t said to be opening', (await spoken()).some((t) => t!.includes('Skrytý')), false);
  // Another project opened meanwhile: the one left is offered before the slow lists
  hub.hide();
  sampleOn = false;
  currentProject = { name: 'Jiný', where: 'Google Disk' };
  list = [{ ...failed, left: true }];
  host.backups = async () => list;
  hub['backups'] = [];
  store.listLocal = () => new Promise((r) => (go = () => r([])));
  const shown2 = hub.show();
  await settle();
  eq('#683 left for another project: there before the slow lists, with its own words', [texts(document.querySelector('.hub-recovery'), '.hub-title'), texts(document.querySelector('.hub-recovery'), '.hub-badge'), top()], [['Na Disku'], ['Otevírání přerušeno'], null]);
  go();
  await shown2;
  // No project at all: the sample as before
  hub.hide();
  sampleOn = true;
  list = [];
  store.listLocal = async () => [];
  await hub.show();
  await settle();
  eq('#683 no project of its own: the sample', [top(), cur()!.hidden], [null, false]);
  host.opening = host.sampleShown = undefined;
  host.backups = async () => [];
  host.continueCurrent = cont;
  currentProject = was;
}

// ---- #668: a build without the cloud (`configured` false) – one sentence, never a sign-in
{
  const { NO_CLOUD, NO_CLOUD_LAST } = await import('../src/cloud/nocloud');
  const was = currentProject;
  hub.hide();
  currentProject = { name: 'Ukázka', where: '' };
  host.sampleShown = () => true;
  host.cloudLast = () => true;
  await hub.show();
  await settle();
  const card = () => document.querySelector<HTMLElement>('.hub-top .hub-again');
  const sample = () => document.querySelector<HTMLElement>('.hub-current')!.hidden;
  eq('#668 the last project needs the cloud: „Pokračovat“ says so instead of the sample', [texts(card(), '.hub-kicker'), texts(card(), '.hub-title'), texts(card(), '.hub-nocloud'), sample()], [['Pokračovat'], [NO_CLOUD_LAST], [NO_CLOUD], true]);
  eq('#668 … the sentence is read first', (document.activeElement as HTMLElement).classList.contains('hub-nocloud'), true);
  // Slow lists: drawn again under the focus
  hub.hide();
  const listLocal = store.listLocal;
  let go!: () => void;
  store.listLocal = () => new Promise((r) => (go = () => r([])));
  // (The backups come only once the focus is there.)
  const backups = host.backups;
  let came!: () => void;
  host.backups = () => new Promise((r) => (came = () => r([])));
  const slow = hub.show();
  await settle();
  const early = (document.activeElement as HTMLElement).className;
  came();
  await settle();
  eq('#668 … the backups read: the focus stays on it', (document.activeElement as HTMLElement).className, 'small hub-nocloud');
  host.backups = backups;
  go();
  await slow;
  store.listLocal = listLocal;
  eq('#668 … the lists read: the focus stays on it', [early, (document.activeElement as HTMLElement).className], ['small hub-nocloud', 'small hub-nocloud']);
  // Back in the window, another backup in the list: the sentence keeps the focus
  host.backups = async () => [{ id: 'n1', at: AT, title: 'Jiná', kind: 'memory', locKey: null, fileName: '', unsaved: true, guest: false, owner: null, elsewhere: false, here: false, recent: false }];
  await hub['refreshBackups']();
  eq('#668 … a backup appeared: the focus stays on it', [document.querySelectorAll('.hub-recovery .hub-backup').length, (document.activeElement as HTMLElement).className], [1, 'small hub-nocloud']);
  host.backups = backups;
  await hub['refreshBackups']();
  const seg = [...document.querySelectorAll<HTMLButtonElement>('.hub-new .hub-seg-btn')].find((b) => b.textContent === 'Cloud')!;
  calls.length = 0;
  seg.click();
  eq('#668 a new project in the cloud: reachable, says why, not chosen', [seg.disabled, seg.getAttribute('aria-disabled'), seg.title, seg.getAttribute('aria-pressed'), calls], [false, 'true', NO_CLOUD, 'false', ['explain']]);
  [...document.querySelectorAll<HTMLButtonElement>('.hub-nav .hub-seg-btn')].find((b) => b.textContent === 'Cloud')!.click();
  eq('#668 the „Cloud“ tab', texts(document.querySelector('.hub-lists'), '.hub-continue .muted'), [NO_CLOUD]);
  // The tab clicked: its answer comes into view and is read, also under the cards of the backups (#690).
  {
    const views: string[] = [];
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { views.push(this.textContent ?? ''); };
    const tab = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.hub-nav .hub-seg-btn')].find((b) => b.textContent === name)!.click();
    tab('Všechno');
    const quiet = views.length;
    tab('Cloud');
    await new Promise((r) => setTimeout(r, 400));
    eq('#690 „Cloud“ clicked: the explanation brought into view and announced', [quiet, views.length, views[0]?.includes(NO_CLOUD), saidLines(NO_CLOUD)], [0, 1, true, ['polite']]);
    Element.prototype.scrollIntoView = into;
  }
  eq('#668 nothing on the page sends to a sign-in', /přihlaste|\.env|Přihlásit/i.test(document.querySelector('#hub')!.textContent ?? ''), false);
  [...document.querySelectorAll<HTMLButtonElement>('.hub-nav .hub-seg-btn')].find((b) => b.textContent === 'Všechno')!.click();
  host.sampleShown = () => false;
  hub.hide();
  await hub.show();
  await settle();
  eq('#668 another project open: that one', [card(), sample()], [null, false]);
  host.sampleShown = host.cloudLast = undefined;
  currentProject = was;
  hub.hide();
}

// ---- a recent file that is gone (#680): its card goes at once, the focus to the one beside
{
  let list = ['a', 'b', 'c'].map((n) => ({ path: `D:/F/${n}.aidraft.json`, name: n, at: 0 })) as unknown as ReturnType<HubHost['recent']>;
  let gone = true;
  let during: (() => void) | null = null;
  const was = [host.isDesktop, host.recent, host.openRecent] as const;
  host.isDesktop = () => true;
  host.recent = () => list;
  host.openRecent = async (r) => {
    await Promise.resolve();
    during?.();
    if (gone) list = list.filter((x) => x.path !== r.path);
  };
  await hub.show();
  await settle();
  const cards = () => [...document.querySelectorAll<HTMLElement>('[data-recent]')];
  const names = () => cards().map((c) => c.querySelector('.hub-title')!.textContent);
  const open = (n: string) => cards().find((c) => c.querySelector('.hub-title')!.textContent === n)!.querySelector<HTMLButtonElement>('.hub-open')!;
  const press = async (n: string) => {
    open(n).focus();
    open(n).click();
    await settle();
  };
  gone = false;
  await press('b');
  eq('#680 a file that only lacks access: its card and the focus stay', [names(), document.activeElement === open('b')], [['a', 'b', 'c'], true]);
  gone = true;
  await press('b');
  eq('#680 a file that is gone: the card goes, the focus on the next one', [names(), document.activeElement === open('c')], [['a', 'c'], true]);
  await press('c');
  eq('#680 … the last one: on the one before', [names(), document.activeElement === open('a')], [['a'], true]);
  const search = () => document.querySelector<HTMLElement>('.hub-tools .hub-search')!;
  await press('a');
  eq('#680 … the only one: its section goes too, the focus in the search', [names(), /Další nedávné/.test(document.querySelector('.hub-lists')!.textContent ?? ''), document.activeElement === search()], [[], false, true]);
  // The user went elsewhere meanwhile: the focus is left there.
  list = ['a', 'b'].map((n) => ({ path: `D:/F/${n}.aidraft.json`, name: n, at: 0 })) as unknown as ReturnType<HubHost['recent']>;
  hub.hide();
  await hub.show();
  await settle();
  during = () => search().focus();
  await press('a');
  eq('#680 … the focus moved meanwhile: it stays there', [names(), document.activeElement === search()], [['b'], true]);
  // Nothing has the focus (a menu closed): the card beside takes it.
  list = ['a', 'b'].map((n) => ({ path: `D:/F/${n}.aidraft.json`, name: n, at: 0 })) as unknown as ReturnType<HubHost['recent']>;
  hub.hide();
  await hub.show();
  await settle();
  during = () => (document.activeElement as HTMLElement).blur();
  await press('a');
  eq('#680 … the focus nowhere: on the card beside', [names(), document.activeElement === open('b')], [['b'], true]);
  // „Otevřít“ of its menu.
  during = null;
  cards()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  [...document.querySelectorAll<HTMLElement>('.ctx-menu [role="menuitem"], .context-menu [role="menuitem"], [role="menuitem"]')].find((b) => b.textContent === 'Otevřít')!.click();
  await settle();
  eq('#680 … from its menu too', names(), []);
  // Opened (the Hub is hidden): nothing is touched.
  list = [{ path: 'D:/F/a.aidraft.json', name: 'a', at: 0 }] as unknown as ReturnType<HubHost['recent']>;
  hub.hide();
  await hub.show();
  await settle();
  during = () => hub.hide();
  await press('a');
  eq('#680 the Hub hidden meanwhile: left as it was', names(), ['a']);
  [host.isDesktop, host.recent, host.openRecent] = was;
}

// ---- the start opened the project after its card was drawn (#739): the click goes on with it, never opens it again
{
  const s = store as unknown as { loc: unknown; listLocal(): Promise<unknown[]> };
  const was = [host.isDesktop, host.recent, host.openRecent, host.openLocal, s.listLocal] as const;
  const opened: string[] = [];
  host.isDesktop = () => true;
  host.recent = () => [{ path: 'D:/F/a.aidraft.json', name: 'nedávný', at: 0 }] as unknown as ReturnType<HubHost['recent']>;
  host.openRecent = async (r) => void opened.push(r.name);
  host.openLocal = async (p) => void opened.push(p.name);
  s.listLocal = async () => [{ name: 'místní', dir: 'D:/Moje', file: 'm.aidraft.json', modified: 0 }];
  hub.hide();
  await hub.show();
  await settle();
  const press = async (n: string) => {
    [...document.querySelectorAll<HTMLElement>('.hub-project')].find((c) => c.querySelector('.hub-title')!.textContent === n)!.querySelector<HTMLButtonElement>('.hub-open')!.click();
    await settle();
  };
  const before = continued;
  await press('místní');
  await press('nedávný');
  const other = [...opened, continued - before];
  s.loc = { kind: 'local', dir: 'D:/Moje', file: 'm.aidraft.json' };
  await press('místní');
  s.loc = { kind: 'local', dir: 'D:/F', file: 'a.aidraft.json' };
  await press('nedávný');
  eq('#739 a card drawn before its project was open: goes on with it', [other, opened.length, continued - before], [['místní', 'nedávný', 0], 2, 2]);
  s.loc = { kind: 'local', dir: 'D:/Jinde', file: 'm.aidraft.json' };
  await press('místní');
  eq('#739 … another project open: opened', opened.at(-1), 'místní');
  s.loc = { kind: 'memory' };
  [host.isDesktop, host.recent, host.openRecent, host.openLocal, s.listLocal] = was;
}

// ---- a folder with more projects (#822): only the open one is „otevřený“, the other is opened; the folder is said
{
  const s = store as unknown as { loc: unknown; listLocal(): Promise<unknown[]> };
  const was = [host.isDesktop, host.recent, host.openLocal, s.listLocal] as const;
  const opened: string[] = [];
  host.isDesktop = () => true;
  host.recent = () => ['D:\\Moje\\Dva\\a.aidraft.json', 'D:/Moje/Dva/s.fountain', 'D:/Moje/Celý/k.aidraft.json', 'D:/Moje/Celý dalsi/z.aidraft.json'].map((path) => ({ path, name: `nedávný ${/([^\\/])\.[a-z.]+$/.exec(path)![1]}`, at: 0 })) as unknown as ReturnType<HubHost['recent']>;
  host.openLocal = async (p) => void opened.push(p.name);
  s.listLocal = async () => [...['a', 'b'].map((name) => ({ name, dir: 'D:/Moje/Dva', file: `${name}.aidraft.json`, modified: 0 })), { name: 'Celý', dir: 'D:/Moje/Celý', file: 'Celý.aidraft.json', modified: 0 }];
  s.loc = { kind: 'local', dir: 'D:\\Moje\\Dva', file: 'a.aidraft.json' };
  hub.hide();
  await hub.show();
  await settle();
  const card = (n: string) => [...document.querySelectorAll<HTMLElement>('.hub-project')].find((c) => c.querySelector('.hub-title')!.textContent === n);
  const says = (n: string) => [/otevřený/.test(card(n)!.textContent!), /složka/.test(card(n)!.textContent!) && card(n)!.textContent!.includes('Dva')];
  eq('#822 two projects of one folder: which one is open, their folder', [says('a'), says('b'), says('Celý')], [[true, true], [false, true], [false, false]]);
  card('b')!.querySelector<HTMLButtonElement>('.hub-open')!.click();
  await settle();
  eq('#822 … the other one is opened', opened, ['b']);
  eq('#822 a recent file is hidden when it has a card or is in a project’s own folder; another file of a mixed folder and a folder whose name begins the same stay', ['a', 's', 'k', 'z'].map((x) => !!card(`nedávný ${x}`)), [false, true, false, true]);
  s.loc = { kind: 'memory' };
  [host.isDesktop, host.recent, host.openLocal, s.listLocal] = was;
}

// #706: the changes of a backup were sent (or it was taken over) elsewhere: the card goes without coming back here
{
  hub.hide();
  const b706 = (id: string): BackupInfo => ({ id, at: AT, title: id, kind: 'drive', locKey: `drive:${id}`, fileName: id, unsaved: true, guest: false, owner: null, elsewhere: false, here: false, recent: false });
  let list = [b706('n1'), b706('n2')];
  let reads = 0;
  const was = host.backups;
  host.backups = async () => (reads++, list);
  await hub.show();
  await settle();
  const names = () => [...document.querySelectorAll('.hub-backup .hub-title')].map((x) => x.textContent);
  const shown = names();
  list = [b706('n2')];
  reads = 0;
  for (let i = 0; i < 4; i++) hub.backupsChanged();
  await new Promise((r) => setTimeout(r, 700));
  await settle();
  eq('#706 told by another window: the card goes, read once', [shown, names(), reads], [['n1', 'n2'], ['n2'], 1]);
  // Pressed, or the page being read just now: read afterwards, never lost
  const h706 = hub as unknown as { pressed: boolean; loading: boolean };
  list = [b706('n2'), b706('n3')];
  for (const k of ['pressed', 'loading'] as const) {
    reads = 0;
    h706[k] = true;
    hub.backupsChanged();
    await new Promise((r) => setTimeout(r, 700));
    const during = reads;
    h706[k] = false;
    await new Promise((r) => setTimeout(r, 700));
    await settle();
    eq(`#706 told while ${k}: read once it is over`, [during, reads], [0, 1]);
  }
  eq('#706 … and shown', names(), ['n2', 'n3']);
  // Pressed, or an action of another card started, only while the backups are being read: nothing moves, drawn once it is over
  const h2 = hub as unknown as { pressed: boolean; backupBusy: boolean };
  for (const [k, next] of [['pressed', [b706('n3')]], ['backupBusy', [b706('n2'), b706('n3')]]] as const) {
    const had = names();
    list = [...next];
    host.backups = async () => ((h2[k] = true), list);
    hub.backupsChanged();
    await new Promise((r) => setTimeout(r, 700));
    await settle();
    const during = names();
    host.backups = async () => (reads++, list);
    h2[k] = false;
    await new Promise((r) => setTimeout(r, 700));
    await settle();
    eq(`#706 ${k} while it is being read: nothing moves, shown once it is over`, [during, names()], [had, next.map((b) => b.id)]);
  }
  // „Obnovit“ on a card whose changes were sent just before: the card goes, what was said is read above the lists
  {
    const had = host.restoreBackup;
    list = [b706('n2'), b706('n3')];
    await hub['refreshBackups']();
    host.restoreBackup = async () => ((list = [b706('n2')]), 'Soubor je otevřený v jiném okně.');
    document.getElementById('bk-n3')!.closest('.hub-backup')!.querySelector<HTMLButtonElement>('[data-act="restore"]')!.click();
    await settle();
    const note = document.getElementById('hub-recovery-note');
    eq('#706 the card gone after its action: said above the lists, focused', [names(), note?.textContent, !!note && document.activeElement === note], [['n2'], 'Soubor je otevřený v jiném okně.', true]);
    hub.hide();
    await hub.show();
    await settle();
    eq('#706 … not said again once Projekty were left', document.getElementById('hub-recovery-note'), null);
    // Another account signed in while the action ran: nothing of it is told to that one
    const acc = cloud as unknown as { user: unknown };
    const me = acc.user;
    list = [b706('n2'), b706('n3')];
    await hub['refreshBackups']();
    host.restoreBackup = async () => ((acc.user = { uid: 'u-other', name: 'Jiný', email: 'x@example.com' }), (list = [b706('n2')]), 'Soubor je otevřený v jiném okně.');
    document.getElementById('bk-n3')!.closest('.hub-backup')!.querySelector<HTMLButtonElement>('[data-act="restore"]')!.click();
    await settle();
    eq('#706 … nor to another account', [names(), document.getElementById('hub-recovery-note')], [['n2'], null]);
    acc.user = me;
    host.restoreBackup = had;
    // All read again (Drive connected in another window): writing in the search goes on
    const search = () => document.querySelector<HTMLInputElement>('.hub-search')!;
    search().focus();
    search().value = 'abc';
    search().dispatchEvent(new Event('input', { bubbles: true }));
    search().setSelectionRange(1, 2);
    const old = search();
    await hub['reload']();
    await settle();
    eq('#706 read again while the user types in the search: it goes on', [search() !== old, search().value, document.activeElement === search(), search().selectionStart, search().selectionEnd], [true, 'abc', true, 1, 2]);
    search().value = '';
    search().dispatchEvent(new Event('input', { bubbles: true }));
    search().blur();
    list = [b706('n2'), b706('n3')];
    await hub['refreshBackups']();
  }
  // A question open in a card: nothing is drawn under it, afterwards it is
  const ask = document.createElement('div');
  ask.className = 'hub-backup-confirm';
  document.querySelector('.hub-backup')!.append(ask);
  list = [b706('n3')];
  hub.backupsChanged();
  await new Promise((r) => setTimeout(r, 700));
  await settle();
  const asked = names();
  ask.dispatchEvent(new Event('focusout', { bubbles: true }));
  ask.remove();
  await new Promise((r) => setTimeout(r, 700));
  await settle();
  eq('#706 told while a question is open: drawn once it is answered', [asked, names()], [['n2', 'n3'], ['n3']]);
  reads = 1;
  hub.hide();
  hub.backupsChanged();
  await new Promise((r) => setTimeout(r, 700));
  eq('#706 the page is not shown: nothing read', reads, 1);
  host.backups = was;
}

// #831 (D-274): the own shared projects without a file – a card of their own, opened and saved from it; another account sees none.
{
  hub.hide();
  const C = cloud as unknown as { user: unknown; listShared: () => Promise<unknown[]> };
  const was = { user: C.user, list: C.listShared, open: host.openShared, save: host.saveShared };
  C.user = { uid: 'uO', name: 'Já', email: 'ja@example.com' };
  const p = (id: string, owner: string, more = {}) => ({ id, title: `Film ${id}`, owner, ownerName: 'Eva', link: 'edit', updatedAt: 1, people: [], member: null, ...more });
  C.listShared = async () => [p('o1', 'uO', { filed: false }), p('o2', 'uO'), p('o3', 'uO', { filed: false, ended: true }), p('o4', 'uO', { filed: true, waits: true }), p('k1', 'uK')];
  const went: string[] = [];
  host.openShared = async (pid) => void went.push(`open ${pid}`);
  host.saveShared = async (pid) => void went.push(`save ${pid}`);
  await hub.show();
  await settle(30);
  const own = () => [...document.querySelectorAll<HTMLElement>('.hub-own')];
  eq('#831 the own ones: what is known of each', own().map((c) => [c.querySelector('.hub-title')?.textContent, c.querySelector('.hub-path')?.textContent, c.querySelector('.hub-save')?.getAttribute('aria-label') ?? null]), [
    ['Film o1', 'Sdílený, zatím bez souboru', 'Uložit jako – Film o1'],
    ['Film o2', 'Sdílený. Pokud má soubor, otevřete radši ten a tato karta zmizí.', 'Uložit jako – Film o2'],
    ['Film o3', 'Sdílení skončilo. V tomto zařízení zůstala kopie – otevřete ji a uložte.', null],
    ['Film o4', 'Sdílený, čekají v něm neodeslané úpravy. Otevřete ho, ať se odešlou.', 'Uložit jako – Film o4'],
  ]);
  const colleagues = [...document.querySelectorAll('.hub-section')].find((s) => s.querySelector('h2')?.textContent === 'Sdíleno se mnou');
  eq('#831 … never among the colleagues’', texts(colleagues ?? null, '.hub-title'), ['Film k1']);
  own()[0].querySelector<HTMLButtonElement>('.hub-open')!.click();
  await settle(30);
  own()[0].querySelector<HTMLButtonElement>('.hub-save')!.click();
  await settle(30);
  eq('#831 … opened, saved', went, ['open o1', 'save o1']);
  const stale = own()[0].querySelector<HTMLButtonElement>('.hub-open')!;
  C.user = { uid: 'uX', name: 'Jiný', email: 'x@example.com' };
  C.listShared = async () => [];
  stale.click();
  const reading = hub['reload']();
  eq('#831 another account: gone at once', [own().length, document.body.textContent!.includes('Film o1'), went.length], [0, false, 2]);
  await reading;
  C.user = was.user;
  C.listShared = was.list;
  host.openShared = was.open;
  host.saveShared = was.save;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
