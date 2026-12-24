// The merge of a branch as a table (#580, D-202): what the main version and the branch did (order checked too) × the
// choice × the branch's file written or not × what came after (merged again at once; the other parts changed and
// merged again; Zpět, the other parts changed and merged again) × who changed the other parts of the project.
// No text and no item goes away or comes back without the choice or a question, a merge is said to be done and its
// branch archived only when it is so, and the same merge again changes nothing. The real BranchView, a fake host.
// Run in parts by tests/branchmatrix-<n>-dom-test.ts (each its own process), so that none takes long.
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

/** What a version did: with the paragraph `x`, with the one before it (`p`), or a new one of its own. */
interface Change {
  name: string;
  text?: true;
  syn?: true;
  del?: true;
  move?: 'nahoru' | 'dolů';
  fresh?: true;
  delP?: true;
}
/** Crossed with everything. */
const CORE: Change[] = [{ name: 'nic' }, { name: 'změnil', text: true }, { name: 'smazal', del: true }, { name: 'nový', fresh: true }];
/** Crossed with each other and with the ones above, every outcome after the merge, both sides' other parts changed. */
const MORE: Change[] = [
  { name: 'přesunul nahoru', move: 'nahoru' },
  { name: 'přesunul dolů', move: 'dolů' },
  { name: 'změnil a přesunul nahoru', text: true, move: 'nahoru' },
  { name: 'změnil a přesunul dolů', text: true, move: 'dolů' },
  { name: 'změnil synopsi', syn: true },
  { name: 'smazal souseda', delP: true },
];
type Pick3 = 'Hlavní' | 'Větev' | 'Obojí';
const PICKS: Pick3[] = ['Hlavní', 'Větev', 'Obojí'];
type After = 'znovu hned' | 'ostatní změněné, znovu' | 'Zpět, ostatní změněné, znovu';
const AFTER: After[] = ['znovu hned', 'ostatní změněné, znovu', 'Zpět, ostatní změněné, znovu'];
type Who = 'nikdo' | 'hlavní' | 'větev' | 'obě';
const WHO: Who[] = ['nikdo', 'hlavní', 'větev', 'obě'];

function edit(p: Project, did: Change, who: 'H' | 'V') {
  const at = () => p.blocks.findIndex((b) => b.id === 'x');
  if (did.text) p.blocks[at()].text = `Odstavec ${who}.`;
  if (did.syn) p.blocks[at()].synopsis = `Synopse ${who}`;
  if (did.del) p.blocks.splice(at(), 1);
  if (did.move) {
    const [x] = p.blocks.splice(at(), 1);
    if (did.move === 'dolů') p.blocks.push(x);
    else p.blocks.splice(1, 0, x);
  }
  if (did.fresh) p.blocks.splice(at() + 1, 0, B(`n${who}`, 'action', `Nový ${who}.`));
  if (did.delP) p.blocks = p.blocks.filter((b) => b.id !== 'p');
}
/** Each side adds one item, deletes one and renames the shared one. */
function editOther(p: Project, who: 'H' | 'V') {
  const e = p.bible.entities;
  e.push(E(`e${who}`, `Přidaná ${who}`));
  p.bible.entities = e.filter((x) => x.id !== `d${who}`);
  p.bible.entities.find((x) => x.id === 'spolu')!.name = `Jméno ${who}`;
}

interface Wanted {
  /** The script: paragraphs with their text and synopsis, in order. */
  blocks: string[];
  alts: string[];
  /** Where the branch's changes end: in the script, only as an alternate, nowhere; null = nothing to decide. */
  how: 'script' | 'alt' | 'main' | null;
  /** The order is the merge's own (both moved the same paragraph elsewhere, both added one at the same place). */
  anyOrder: boolean;
}
/** What the merge must give, from what the versions did and the choice – never from the code under test. */
function wanted(main: Project, h: Change, v: Change, c: Pick3): Wanted {
  const out = main.blocks.map((b) => ({ id: b.id, text: b.text, syn: b.synopsis ?? '' }));
  const at = (id: string) => out.findIndex((b) => b.id === id);
  const hows: ('script' | 'alt' | 'main')[] = [];
  const alts: string[] = [];
  /** A change of the branch only: accepted unless refused. A conflict: only „Větev“ takes it. */
  const plainly = () => (hows.push(c === 'Hlavní' ? 'main' : 'script'), c !== 'Hlavní');
  const place = (x: (typeof out)[number]) => (v.move === 'dolů' ? out.push(x) : v.move === 'nahoru' ? out.splice(1, 0, x) : out.splice(at('p') + 1, 0, x));
  const conflict = !!v.text && (!!h.text || !!h.del);
  if (conflict) {
    hows.push(c === 'Větev' ? 'script' : c === 'Obojí' ? 'alt' : 'main');
    if (c === 'Obojí') alts.push('Odstavec V.');
    if (c === 'Větev') {
      const x = at('x') >= 0 ? out.splice(at('x'), 1)[0] : { id: 'x', text: '', syn: '' };
      x.text = 'Odstavec V.';
      const i = main.blocks.findIndex((b) => b.id === 'x');
      if (v.move || i < 0) place(x);
      else out.splice(i, 0, x);
    }
  } else {
    if (v.text && plainly()) out[at('x')].text = 'Odstavec V.';
    if (v.move && v.move !== h.move && !h.del && !(v.move === 'nahoru' && h.delP) && plainly()) place(out.splice(at('x'), 1)[0]);
  }
  // Both changed the synopsis: both versions in it and a record in the list of conflicts (as elsewhere in the project).
  if (v.syn && !h.del && plainly()) out[at('x')].syn = h.syn ? 'Synopse H ⟦druhá verze: Synopse V⟧' : 'Synopse V';
  if (v.del && !h.del) {
    // Changed or moved down in the main version: decided as a conflict, „Obojí“ keeps it (moved up: „Smazáno ve větvi“).
    const take = h.text || h.move === 'dolů' ? c === 'Větev' : c !== 'Hlavní';
    hows.push(take ? 'script' : 'main');
    if (take) out.splice(at('x'), 1);
  }
  if (v.fresh && plainly()) out.splice(at('x') >= 0 ? at('x') + 1 : at('p') + 1, 0, { id: 'nV', text: 'Nový V.', syn: '' });
  if (v.delP && !h.delP) {
    // The main version moved a paragraph over it: „Obojí“ keeps it (a move is replayed as putting it in again).
    const take = h.move === 'nahoru' ? c === 'Větev' : c !== 'Hlavní';
    hows.push(take ? 'script' : 'main');
    if (take) out.splice(at('p'), 1);
  }
  return {
    blocks: out.map((b) => `${b.id}: ${b.text}${b.syn ? ` [${b.syn}]` : ''}`),
    alts,
    how: hows.includes('alt') ? 'alt' : hows.includes('script') ? 'script' : hows.length ? 'main' : null,
    anyOrder: (!!h.move && !!v.move && h.move !== v.move) || (!!v.fresh && (!!h.fresh || !!h.move)),
  };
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

const script = (p: Project) => p.blocks.map((b) => `${b.id}: ${b.text}${b.synopsis ? ` [${b.synopsis}]` : ''}`);
const altsOf = (p: Project) => (p.alts ?? []).map((a) => a.text).sort();
const bible = (p: Project) => p.bible.entities.map((e) => `${e.id}=${e.name}`).sort();
/** The content the user sees: without the branch's record. */
const content = (p: Project) => JSON.stringify([p.blocks, altsOf(p), bible(p), p.textMarks ?? [], p.meta]);

let n = 0;
const failed: string[] = [];
const check = (row: string, what: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) failed.push(`${row}: ${what}\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`);
};

export async function runPart(part: number, of: number): Promise<never> {
  let k = 0;
  for (const h of [...CORE, ...MORE])
    for (const v of [...CORE, ...MORE])
      for (const c of PICKS) {
        if (k++ % of !== part) continue;
        for (const written of [true, false])
          for (const after of AFTER)
            for (const who of MORE.includes(h) || MORE.includes(v) ? (['obě'] as const) : WHO) {
              const row = `hlavní ${h.name} × větev ${v.name} × ${c} × soubor ${written ? 'přepsaný' : 'nepřepsaný'} × ${after} × ostatní ${who}`;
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
              const want = wanted(main, h, v, c);
              const how = want.how;
              const line = (p: Project) => (want.anyOrder ? script(p).sort() : script(p));
              const wantLine = want.anyOrder ? [...want.blocks].sort() : want.blocks;
              const byBranch = who === 'větev' || who === 'obě';
              const first = await merge(c);
              check(row, '1. scénář', line(main), wantLine);
              check(row, '1. alternativy', altsOf(main), want.alts);
              const wantBible = byBranch
                ? [...bibleBefore.filter((x) => !x.startsWith('dV=') && !x.startsWith('spolu=')), 'eV=Přidaná V', who === 'obě' ? 'spolu=Jméno H' : 'spolu=Jméno V'].sort()
                : bibleBefore;
              check(row, '1. ostatní části', bible(main), wantBible);
              check(row, '1. dotaz na ostatní části', first.asked, false);
              if (who === 'obě') check(row, '1. konflikt ostatních částí zapsaný', (main.mergeConflicts ?? []).some((x) => x.other === 'Jméno V'), true);
              // Both moved it: the place is the merge's, a line of the preview only when it differs from the main version's.
              const sure = !(h.move && v.move && h.move !== v.move);
              const whole = how === null ? byBranch : how === 'script';
              const state = () => findBranch(main, id)!.state;
              if (sure) {
                check(row, '1. archivace', state(), whole ? 'merged' : 'active');
                check(row, '1. „je sloučená“ jen s textem větve ve scénáři', /je sloučená/.test(said), how === 'script' || (how === 'alt' && /je sloučená/.test(said) && /jen jako alternativa/.test(said)));
              }

              // ---- what came after
              if (after.startsWith('Zpět')) {
                // As the editor does: the script, its formatting and the step's own data; the other parts stay.
                main.blocks = clone(before.blocks);
                if (before.textMarks) main.textMarks = clone(before.textMarks);
                else delete main.textMarks;
                main.revisions.marks = clone(before.revisions.marks);
                side!.undo();
                check(row, 'Zpět: scénář', [script(main), altsOf(main), state()], [script(start), altsOf(start), 'active']);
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
              const second = await merge(c);
              // Asked when the other parts would change the project again and its base does not know they were merged.
              if (after !== 'znovu hned' && byBranch) check(row, '2. dotaz na ostatní části', second.asked, !written || after.startsWith('Zpět'));
              if (after === 'znovu hned') check(row, '2. totéž sloučení nic nezmění', content(main), content(mid));
              check(row, '2. scénář', line(main), wantLine);
              check(row, '2. alternativy', altsOf(main), want.alts);
              check(row, '2. ostatní části beze změny', bible(main), bible(mid));
              const twice = clone(main);
              await tick(2); // a later merge time

              // ---- and once more
              await merge(c);
              check(row, '3. další sloučení nic nezmění', content(main), content(twice));
            }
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
}
