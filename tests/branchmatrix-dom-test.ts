// The merge of a branch as a table (#580, D-202): what the main version and the branch did with a paragraph × the
// choice × the branch's file written or not × what came after (merged again at once; the other parts changed and
// merged again; Zpět, the other parts changed and merged again) × who changed the other parts of the project.
// No text and no item goes away or comes back without the choice or a question, a merge is said to be done and its
// branch archived only when it is so, and the same merge again changes nothing. The real BranchView, a fake host.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { win } from './dom-setup';
import 'fake-indexeddb/auto';
const fake = win as unknown as { indexedDB?: IDBFactory; IDBKeyRange?: typeof IDBKeyRange };
Object.assign(globalThis, { indexedDB: globalThis.indexedDB ?? fake.indexedDB, IDBKeyRange: globalThis.IDBKeyRange ?? fake.IDBKeyRange });
import type { BranchHost, StepSideLike } from '../src/branchview';
import type { Block, Project } from '../src/types';
const { BranchView } = await import('../src/branchview');
const { makeBranch, findBranch } = await import('../src/branches');
const { newProject, normalizeProject } = await import('../src/types');

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
type Entity = Project['bible']['entities'][number];
const E = (id: string, name: string) => ({ id, kind: 'character', name }) as unknown as Entity;

/** What a version did with the paragraph `x` (`new` = its own new paragraph). */
type Did = 'nic' | 'změnil' | 'smazal' | 'přesunul' | 'nový';
const DID: Did[] = ['nic', 'změnil', 'smazal', 'přesunul', 'nový'];
type Pick3 = 'Hlavní' | 'Větev' | 'Obojí';
const PICKS: Pick3[] = ['Hlavní', 'Větev', 'Obojí'];
type After = 'znovu hned' | 'ostatní změněné, znovu' | 'Zpět, ostatní změněné, znovu';
const AFTER: After[] = ['znovu hned', 'ostatní změněné, znovu', 'Zpět, ostatní změněné, znovu'];
type Who = 'nikdo' | 'hlavní' | 'větev' | 'obě';
const WHO: Who[] = ['nikdo', 'hlavní', 'větev', 'obě'];

function edit(p: Project, did: Did, who: 'H' | 'V') {
  const i = p.blocks.findIndex((b) => b.id === 'x');
  if (did === 'změnil') p.blocks[i].text = `Odstavec ${who}.`;
  else if (did === 'smazal') p.blocks.splice(i, 1);
  else if (did === 'přesunul') {
    const [x] = p.blocks.splice(i, 1);
    if (who === 'H') p.blocks.push(x);
    else p.blocks.splice(1, 0, x);
  } else if (did === 'nový') p.blocks.splice(i + 1, 0, B(`n${who}`, 'action', `Nový ${who}.`));
}
/** Each side adds one item, deletes one and renames the shared one. */
function editOther(p: Project, who: 'H' | 'V') {
  const e = p.bible.entities;
  e.push(E(`e${who}`, `Přidaná ${who}`));
  p.bible.entities = e.filter((x) => x.id !== `d${who}`);
  p.bible.entities.find((x) => x.id === 'spolu')!.name = `Jméno ${who}`;
}

/** Where the branch's change of the paragraph ends: in the script, as an alternate, nowhere; null = nothing of it to decide. */
function ends(h: Did, v: Did, c: Pick3): 'script' | 'alt' | 'main' | null {
  if (v === 'nic') return null;
  if (v === 'nový') return c === 'Hlavní' ? 'main' : 'script';
  if (v === 'smazal') return h === 'smazal' ? null : h === 'změnil' || h === 'přesunul' ? (c === 'Větev' ? 'script' : 'main') : c === 'Hlavní' ? 'main' : 'script';
  if (v === 'přesunul') return h === 'smazal' ? null : c === 'Hlavní' ? 'main' : 'script';
  // changed in the branch: a conflict when the main version changed or deleted it too
  if (h === 'změnil' || h === 'smazal') return c === 'Hlavní' ? 'main' : c === 'Větev' ? 'script' : 'alt';
  return c === 'Hlavní' ? 'main' : 'script';
}
/** The paragraphs expected after the merge (id: text), and the alternates. */
function wanted(h: Did, v: Did, c: Pick3): { texts: Record<string, string>; alts: string[] } {
  const texts: Record<string, string> = { s: 'INT. BYT - DEN', p: 'První.', q: 'Poslední.' };
  const how = ends(h, v, c);
  const own = h === 'smazal' ? undefined : h === 'změnil' ? 'Odstavec H.' : 'Odstavec.';
  const x = v === 'změnil' && how === 'script' ? 'Odstavec V.' : v === 'smazal' && how === 'script' ? undefined : own;
  if (x !== undefined) texts.x = x;
  if (h === 'nový') texts.nH = 'Nový H.';
  if (v === 'nový' && how === 'script') texts.nV = 'Nový V.';
  return { texts, alts: how === 'alt' ? ['Odstavec V.'] : [] };
}

let main!: Project;
let file = '';
let elsewhere = false;
let side: StepSideLike | null = null;
let before!: Project;
let said = '';
const KEY = 'local:/projekty/vetev.aidraft.json';
const host: BranchHost = {
  project: () => main,
  name: () => 'Film',
  locKey: () => 'local:/projekty/Film.aidraft.json',
  refused: () => false,
  guest: () => false,
  openAsNew: async () => null,
  openKey: async () => false,
  readKey: async () => file,
  pickFile: async () => ({ content: file, key: KEY }),
  rewriteKey: async (_k, change) => {
    const next = change(file);
    if (next === null) return 'left';
    file = next;
    return 'written';
  },
  openElsewhere: async () => elsewhere,
  keepVersion: async () => true,
  applyMerged: (p, s) => {
    before = clone(main);
    main = normalizeProject(clone(p));
    side = s;
    return null;
  },
  keepImages: async () => undefined,
  recordSide: () => undefined,
  changed: () => undefined,
  author: () => '',
  say: (t) => void (said = t),
  prompt: async () => null,
  confirm: async () => true,
};
const view = new BranchView(host);
const $ = <T extends Element>(q: string) => document.querySelector<T>(`.merge-dialog ${q}`);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 4000 && !ok(); i++) await tick();
  if (!ok()) throw new Error('čekání vypršelo');
};
/** The preview, the choice made at every change, merged; the question about the other parts left at its default. */
async function merge(c: Pick3): Promise<{ asked: boolean; shown: string[] }> {
  void view.mergeRecord(null);
  await until(() => !!document.querySelector('.merge-dialog[open]'));
  const names = c === 'Hlavní' ? ['main', 'reject'] : c === 'Větev' ? ['branch', 'accept'] : ['both', 'accept'];
  for (const li of document.querySelectorAll('.merge-dialog .mrg-item')) li.querySelector<HTMLInputElement>(names.map((n) => `input[value="${n}"]`).join(', '))!.click();
  const shown = [...document.querySelectorAll('.merge-dialog .mrg-out')].map((x) => x.textContent ?? '');
  const asked = !!$('.mrg-again');
  said = '';
  $<HTMLButtonElement>('.mrg-merge')!.click();
  await until(() => !!said);
  return { asked, shown };
}

const texts = (p: Project) => Object.fromEntries(p.blocks.map((b) => [b.id, b.text]).sort());
const altsOf = (p: Project) => (p.alts ?? []).map((a) => a.text).sort();
const bible = (p: Project) => p.bible.entities.map((e) => `${e.id}=${e.name}`).sort();
/** The content the user sees: without the branch's record. */
const content = (p: Project) => JSON.stringify([p.blocks, altsOf(p), bible(p), p.textMarks ?? [], p.meta]);
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort());

let n = 0;
const failed: string[] = [];
const check = (row: string, what: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) failed.push(`${row}: ${what}\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`);
};

for (const h of DID)
  for (const v of DID)
    for (const c of PICKS)
      for (const written of [true, false])
        for (const after of AFTER)
          for (const who of WHO) {
            const row = `hlavní ${h} × větev ${v} × ${c} × soubor ${written ? 'přepsaný' : 'nepřepsaný'} × ${after} × ostatní ${who}`;
            const id = `m${n++}`;
            main = newProject([B('s', 'scene', 'INT. BYT - DEN'), B('p', 'action', 'První.'), B('x', 'action', 'Odstavec.'), B('q', 'action', 'Poslední.')]);
            main.bible.entities = [E('spolu', 'Jméno'), E('dH', 'Smaže hlavní'), E('dV', 'Smaže větev')];
            main = normalizeProject(main);
            main.branches = [{ id, name: 'V', at: 1, state: 'active', st: 1 }];
            const made = await makeBranch(main, { id, name: 'V', at: 1 }, 'Film');
            if ('error' in made) throw new Error(made.error);
            const br = normalizeProject(clone(made));
            edit(br, v, 'V');
            if (who === 'větev' || who === 'obě') editOther(br, 'V');
            edit(main, h, 'H');
            if (who === 'hlavní' || who === 'obě') editOther(main, 'H');
            main = normalizeProject(main);
            file = JSON.stringify(br);
            elsewhere = !written;
            const start = clone(main);
            const bibleBefore = bible(main);

            // ---- the merge
            const how = ends(h, v, c);
            const byBranch = who === 'větev' || who === 'obě';
            const first = await merge(c);
            const want = wanted(h, v, c);
            check(row, '1. scénář', texts(main), sorted(want.texts));
            check(row, '1. alternativy', altsOf(main), want.alts);
            const wantBible = byBranch
              ? [...bibleBefore.filter((x) => !x.startsWith('dV=') && !x.startsWith('spolu=')), 'eV=Přidaná V', who === 'obě' ? 'spolu=Jméno H' : 'spolu=Jméno V'].sort()
              : bibleBefore;
            check(row, '1. ostatní části', bible(main), wantBible);
            check(row, '1. dotaz na ostatní části', first.asked, false);
            if (who === 'obě') check(row, '1. konflikt ostatních částí zapsaný', (main.mergeConflicts ?? []).some((x) => x.other === 'Jméno V'), true);
            // Both moved it: the place is the merge's, a line of the preview only when it differs from the main version's.
            const sure = !(h === 'přesunul' && v === 'přesunul');
            const whole = how === null ? byBranch : how === 'script';
            const state = () => findBranch(main, id)!.state;
            if (sure) {
              check(row, '1. archivace', state(), whole ? 'merged' : 'active');
              check(row, '1. „je sloučená“ jen s textem větve ve scénáři', /je sloučená/.test(said), how === 'script');
            }

            // ---- what came after
            if (after.startsWith('Zpět')) {
              // As the editor does: the script, its formatting and the step's own data; the other parts stay.
              main.blocks = clone(before.blocks);
              if (before.textMarks) main.textMarks = clone(before.textMarks);
              else delete main.textMarks;
              main.revisions.marks = clone(before.revisions.marks);
              side!.undo();
              check(row, 'Zpět: scénář', [texts(main), altsOf(main), state()], [texts(start), altsOf(start), 'active']);
            }
            if (after !== 'znovu hned') {
              // Deleted what the branch brought, returned what it deleted, renamed the shared one again.
              const e = main.bible.entities.filter((x) => x.id !== 'eV');
              if (!e.some((x) => x.id === 'dV')) e.push(E('dV', 'Smaže větev'));
              e.find((x) => x.id === 'spolu')!.name = 'Jméno potom';
              main.bible.entities = e;
              main = normalizeProject(main);
            }
            const mid = clone(main);
            await tick(2); // a later merge time

            // ---- merged again with the same choice
            await merge(c);
            if (after === 'znovu hned') check(row, '2. totéž sloučení nic nezmění', content(main), content(mid));
            check(row, '2. scénář', texts(main), sorted(want.texts));
            check(row, '2. alternativy', altsOf(main), want.alts);
            check(row, '2. ostatní části beze změny', bible(main), bible(mid));
            const twice = clone(main);
            await tick(2); // a later merge time

            // ---- and once more
            await merge(c);
            check(row, '3. další sloučení nic nezmění', content(main), content(twice));
          }

console.log(`${n} kombinací`);
// One line for every kind of failure: what the versions did, the choice and the check, how many rows, the first one.
const kinds = new Map<string, string[]>();
for (const f of failed) {
  const [h, v, c] = f.split(' × ');
  const k = `${h} × ${v} × ${c}: ${f.split('\n')[0].split(': ').slice(1).join(': ')}`;
  kinds.set(k, [...(kinds.get(k) ?? []), f]);
}
for (const [k, l] of kinds) console.log(`FAIL ${k} (${l.length}×) – ${l[0]}`);
console.log(failed.length ? `\n${failed.length} FAILED` : `OK   ${n} kombinací sloučení větve\n\nALL PASSED`);
process.exit(failed.length ? 1 : 0);
