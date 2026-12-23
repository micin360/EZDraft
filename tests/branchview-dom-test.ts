// The merge of a branch in a DOM (#507): the real BranchView with a fake host. Zpět of a merge gives the
// branch's record back (also when the record came through the shared document in another field order); the
// merge after a merge undone starts from the earlier merge's base kept on this device (only what that merge
// didn't take is offered); a branch file open in another window keeps its base – said, nothing written.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle, win } from './dom-setup';
import 'fake-indexeddb/auto';
// fake-indexeddb installs itself on the (happy-dom) window, Dexie looks on globalThis: there too (in memory).
const fake = win as unknown as { indexedDB?: IDBFactory; IDBKeyRange?: typeof IDBKeyRange };
Object.assign(globalThis, { indexedDB: globalThis.indexedDB ?? fake.indexedDB, IDBKeyRange: globalThis.IDBKeyRange ?? fake.IDBKeyRange });
import type { BranchHost, StepSideLike } from '../src/branchview';
import type { Block, Project } from '../src/types';
const { BranchView } = await import('../src/branchview');
const { makeBranch, rememberPlaces, findBranch, MERGED_BASE } = await import('../src/branches');
const { getDoc } = await import('../src/local/db');
const { newProject, normalizeProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const KEY = 'local:/projekty/Film – Varianta.aidraft.json';
let main = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Začátek.')]);
main.branches = [{ id: 'b1', name: 'Varianta', at: 1, state: 'active', st: 1 }];
const made = await makeBranch(main, { id: 'b1', name: 'Varianta', at: 1 }, 'Film');
if ('error' in made) throw new Error(made.error);
const files = new Map<string, string>();
const branch = normalizeProject(clone(made));
branch.blocks.push(B('n1', 'action', 'První z větve.'), B('n2', 'action', 'Druhá z větve.'));
files.set(KEY, JSON.stringify(branch));
await rememberPlaces('b1', { branch: KEY, main: 'local:/projekty/Film.aidraft.json' });

const sides: StepSideLike[] = [];
const said: string[] = [];
let elsewhere: boolean | null | 'throw' = false;
const askedFor: string[] = [];
let writes = 0;
/** This window's file (null = none: an unsaved project). */
let ownKey: string | null = 'local:/projekty/Film.aidraft.json';
let prompts = 0;
let refused = false;
let onPrompt: (() => string) | null = null;
const host: BranchHost = {
  project: () => main,
  name: () => 'Film',
  locKey: () => ownKey,
  refused: () => refused,
  guest: () => false,
  openAsNew: async () => null,
  openKey: async () => false,
  readKey: async (k) => files.get(k)!,
  pickFile: async () => null,
  rewriteKey: async (k, change) => {
    const next = change(files.get(k)!);
    if (next === null) return 'left';
    files.set(k, next);
    writes++;
    return 'written';
  },
  openElsewhere: async (k) => {
    askedFor.push(k);
    if (elsewhere === 'throw') throw new Error('locks');
    return elsewhere;
  },
  keepVersion: async () => true,
  applyMerged: (p, side) => {
    main = clone(p);
    sides.push(side);
    return null;
  },
  keepImages: async () => undefined,
  recordSide: () => undefined,
  changed: () => undefined,
  author: () => '',
  say: (t) => void said.push(t),
  prompt: async () => {
    prompts++;
    return onPrompt?.() ?? null;
  },
  confirm: async () => true,
};
const view = new BranchView(host);
const offered = () => [...document.querySelectorAll<HTMLElement>('.merge-dialog .mrg-item')].map((x) => x.dataset.key);
const mergeNow = async () => {
  document.querySelector<HTMLButtonElement>('.merge-dialog .mrg-merge')!.click();
  await settle();
};
const record = () => findBranch(main, 'b1');

// 1st merge: n1 rejected, n2 taken; archived.
await view.mergeRecord(record()!);
await settle();
eq('1st merge: both paragraphs offered (nothing said)', [offered(), said], [['add:n1', 'add:n2'], []]);
const li = document.querySelector<HTMLElement>('.merge-dialog .mrg-item[data-key="add:n1"]')!;
li.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
await mergeNow();
const texts = () => main.blocks.map((b) => b.text);
const m1 = record()?.m;
eq('1st merge: n2 in, n1 not; the branch merged and its base moved', [texts(), record()?.state, typeof m1, (JSON.parse(files.get(KEY)!) as Project).branch?.mt === m1, writes], [['INT. BYT - DEN', 'Začátek.', 'Druhá z větve.'], 'merged', 'number', true, 1]);

// Zpět of the 1st merge after its record came through the shared document (fields in another order): back to active.
{
  const r = record()!;
  const doc = Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)).filter(([k]) => k !== 'id'));
  main.branches = [{ ...doc, id: r.id } as unknown as typeof r];
  const keep = clone(main);
  sides[0].undo();
  eq('#507: Zpět of the merge – the record active again, no merge time (field order of the shared document)', [record()?.state, record()?.m], ['active', undefined]);
  sides[0].redo();
  eq('…Znovu merges it again', [record()?.state, record()?.m], ['merged', m1]);
  main = keep;
}

// The branch changes on; the 2nd merge offers only that.
{
  const b = JSON.parse(files.get(KEY)!) as Project;
  b.blocks.push(B('n3', 'action', 'Třetí z větve.'));
  files.set(KEY, JSON.stringify(b));
}
// A later merge time than the first (never the same millisecond).
await settle(5);
const before2 = clone(main);
await view.mergeRecord(record()!);
await settle();
eq('2nd merge: only the new paragraph offered', offered(), ['add:n3']);
await mergeNow();
const m2 = record()?.m;
eq('2nd merge: n3 in, the base moved again; the 1st merge\'s base kept on this device', [texts().includes('Třetí z větve.'), m2 !== m1, !!(await getDoc(`${MERGED_BASE}b1:${m1}`))?.content], [true, true, true]);

// Zpět of the 2nd merge (the record first, then the script – as the editor does): the next merge starts from the 1st merge's base.
sides[1].undo();
main.blocks = before2.blocks;
eq('#507: Zpět of the 2nd merge – the record of the 1st merge back', [record()?.m, record()?.state], [m1, 'merged']);
await view.mergeRecord(record()!);
await settle();
eq('#507: merged again – only what the undone merge brought (the 1st merge\'s rejected paragraph not offered again)', offered(), ['add:n3']);
document.querySelector<HTMLDialogElement>('.merge-dialog')!.close();

// The branch file open in another window: merged, its base not moved – said.
elsewhere = true;
const was = files.get(KEY);
const w0 = writes;
await view.mergeRecord(record()!);
await settle();
await mergeNow();
eq('#507: the branch open in another window – merged, the file not written, said', [texts().includes('Třetí z větve.'), files.get(KEY) === was, writes - w0, /otevřený v jiném okně/.test(said.at(-1) ?? '')], [true, true, 0, true]);
eq('#507: asked about the branch file itself', askedFor.at(-1), KEY);

// Can't be told (no Web Locks / the query failed): as before #507 – the file written, the base moved.
for (const how of [null, 'throw'] as const) {
  elsewhere = how;
  const b = JSON.parse(files.get(KEY)!) as Project;
  b.blocks.push(B(`x${how}`, 'action', `Další z větve (${how}).`));
  files.set(KEY, JSON.stringify(b));
  await settle(5);
  const w1 = writes;
  await view.mergeRecord(record()!);
  await settle();
  await mergeNow();
  eq(`#507: open elsewhere unknown (${how}) – the base moved as before`, [writes - w1, JSON.parse(files.get(KEY)!).branch.mt === record()?.m], [1, true]);
}

// „Vytvořit větev…“ in a window without a file (an unsaved project, #507 manual test step 1): said, nothing asked or made.
{
  ownKey = null;
  const n0 = main.branches?.length ?? 0;
  const p0 = prompts;
  await view.create();
  eq('unsaved project: „Nejdřív projekt uložte…“ said, no name asked, no branch made', [said.at(-1), prompts - p0, main.branches?.length ?? 0], ['Nejdřív projekt uložte (Soubor › Uložit jako) – větev vznikne vedle něj.', 0, n0]);
  ownKey = 'local:/projekty/Film.aidraft.json';
}

// The project became read-only while the branch's name was asked for (#575): no branch, no record.
{
  const before = JSON.stringify(main.branches);
  onPrompt = () => ((refused = true), 'Pozdní');
  await view.create();
  eq('#575: read-only while asking for the name – no branch made', JSON.stringify(main.branches), before);
  refused = false;
  onPrompt = null;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
