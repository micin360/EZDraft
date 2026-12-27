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
import type { Choice, MergeItem } from '../src/branchmerge';
import type { Block, Project } from '../src/types';
const { BranchView, outcomeText } = await import('../src/branchview');
const { makeBranch, rememberPlaces, findBranch, MERGED_BASE } = await import('../src/branches');
const { getDoc } = await import('../src/local/db');
const { OTHER_PROJECT } = await import('../src/askdelete');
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
  // Until the merge is really done: a busy computer needs more than the usual moment.
  for (let i = 0; i < 300 && (view as unknown as { busy: boolean }).busy; i++) await new Promise((r) => setTimeout(r, 10));
  await settle(5);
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
  eq('#575: read-only while asking for the name – no branch made, said why', [JSON.stringify(main.branches), said.at(-1)], [before, 'Projekt je teď jen pro čtení – nic se nezměnilo.']);
  refused = false;
  // #767: the same project loaded again while asked – the branch is made of it, the name typed is not lost; another one – nothing
  const { anotherProject } = await import('../src/projectturn');
  const names = () => main.branches!.map((x) => x.name);
  onPrompt = () => (anotherProject(), (main = clone(main)), 'Cizí');
  await view.create();
  eq('#767: another project while asking for the name – no branch, said', [names().includes('Cizí'), said.at(-1)], [false, OTHER_PROJECT]);
  onPrompt = () => ((main = clone(main)), 'Po načtení');
  await view.create();
  eq('#767: the same project loaded again – the branch is recorded in what is shown now', names().includes('Po načtení'), true);
  main.branches = JSON.parse(before) as typeof main.branches;
  onPrompt = null;
}

// #580: the main version's paragraph changed by a colleague while the preview is open. What the preview shows of each
// choice is what the project has; merged and archived are said only when it is so.
{
  elsewhere = false;
  const doc = document;
  const run = async (id: string, edit: (b: Project) => void, remote?: (m: Project) => void) => {
    main = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('t1', 'action', 'Třetí.'), B('t2', 'action', 'Čtvrtý.')]);
    main.branches = [{ id, name: 'Vedlejší', at: 1, state: 'active', st: 1 }];
    const m = await makeBranch(main, { id, name: 'Vedlejší', at: 1 }, 'Film');
    if ('error' in m) throw new Error(m.error);
    const b = normalizeProject(clone(m));
    edit(b);
    const key = `local:/projekty/${id}.aidraft.json`;
    files.set(key, JSON.stringify(b));
    await rememberPlaces(id, { branch: key, main: ownKey! });
    // Without a change during the preview: the conflict is there from the start.
    if (!remote) main.blocks[1].text = 'Třetí od kolegy.';
    await view.mergeRecord(findBranch(main, id)!);
    await settle();
    if (remote) {
      remote(main);
      await mergeNow();
    }
    return key;
  };
  const edited = (b: Project) => void (b.blocks[1].text = 'Třetí ve větvi.');
  const during = (m: Project) => void (m.blocks[1].text = 'Třetí od kolegy, během náhledu.');
  const item = (id = 't1') => doc.querySelector<HTMLElement>(`.merge-dialog .mrg-item[data-key$=":${id}"]`)!;
  const out = (id?: string) => item(id).querySelector('.mrg-out')!.textContent;
  const pickRadio = (v: string, id?: string) => item(id).querySelector<HTMLInputElement>(`input[value="${v}"]`)!.click();
  const box = () => doc.querySelector<HTMLInputElement>('.merge-dialog .mrg-archive input')!;
  const totals = () => doc.querySelector('.merge-dialog .mrg-totals')!.textContent ?? '';
  const alts = () => (main.alts ?? []).map((a) => [a.b, a.text]);
  const T = 'Třetí od kolegy, během náhledu.';

  const k1 = await run('c1', edited, during);
  eq('#580: changed during the preview – prepared again, a conflict, nothing merged', [offered(), /znovu připravený/.test(said.at(-1) ?? ''), main.blocks[1].text, findBranch(main, 'c1')?.state], [['conflict:t1'], true, T, 'active']);
  eq('#580: „Obojí“ says the branch\'s text will not be in the script, and is not archived by itself', [out(), box().checked, /jen jako alternativa: 1/.test(totals())], [`Ve scénáři bude: „${T}“ Text z větve ve scénáři nebude, uloží se jako alternativa odstavce: „Třetí ve větvi.“`, false, true]);
  eq('#580: no text of the branch in the name of the choice', /Třetí/.test(item().querySelector('legend')!.textContent ?? ''), false);
  pickRadio('branch');
  eq('#580: „Z větve“ shown at once, archived again', [out(), box().checked], ['Ve scénáři bude: „Třetí ve větvi.“', true]);
  pickRadio('main');
  eq('#580: „Hlavní verze“ – nothing taken, not archived', [out(), box().checked], [`Ve scénáři bude: „${T}“`, false]);
  pickRadio('both');
  await mergeNow();
  eq('#580: „Obojí“ merged – the main text in the script, the branch\'s an alternate, the branch active', [main.blocks[1].text, alts(), findBranch(main, 'c1')?.state], [T, [['t1', 'Třetí ve větvi.']], 'active']);
  eq('#580: …and said so, never „je sloučená“', [/^Do scénáře se z větve „Vedlejší“ nic nedostalo/.test(said.at(-1) ?? ''), /panelu Alternativy/.test(said.at(-1) ?? ''), /je sloučená/.test(said.at(-1) ?? ''), /nearchivovala/.test(said.at(-1) ?? '')], [true, true, false, true]);
  eq('#580: the base not moved, no merge time – the branch is not merged yet', [(JSON.parse(files.get(k1)!) as Project).branch?.mt, findBranch(main, 'c1')?.m], [undefined, undefined]);
  sides.at(-1)!.undo();
  sides.at(-1)!.redo();
  eq('#580: …Zpět and Znovu keep its record', [findBranch(main, 'c1')?.state, alts()], ['active', [['t1', 'Třetí ve větvi.']]]);
  await view.mergeRecord(findBranch(main, 'c1')!);
  await settle();
  eq('#580: merged again – the same change offered', [offered(), box().checked], [['conflict:t1'], false]);
  pickRadio('branch');
  await mergeNow();
  eq('#580: …now taken: the branch\'s text in the script, archived, the base moved', [main.blocks[1].text, findBranch(main, 'c1')?.state, (JSON.parse(files.get(k1)!) as Project).branch?.mt === findBranch(main, 'c1')?.m, typeof findBranch(main, 'c1')?.m], ['Třetí ve větvi.', 'merged', true, 'number']);
  await view.mergeRecord(findBranch(main, 'c1')!);
  await settle();
  eq('#580: nothing new in the branch – not archived by itself', [offered(), box().checked, /nic nepřevezme/.test(totals())], [[], false, true]);
  await mergeNow();
  eq('#580: …said so', /^Ve větvi „Vedlejší“ není nic nového ke sloučení\./.test(said.at(-1) ?? ''), true);

  // #618: „Obojí“, merged again with „Z větve“ – the alternate with the same text goes; Zpět / Znovu with the script.
  await run('d1', edited, during);
  pickRadio('both');
  await mergeNow();
  eq('#618: „Obojí“ – the branch\'s text as an alternate', [main.blocks[1].text, alts()], [T, [['t1', 'Třetí ve větvi.']]]);
  await view.mergeRecord(findBranch(main, 'd1')!);
  await settle();
  pickRadio('branch');
  await mergeNow();
  eq('#618: „Z větve“ then – the text in the script, no alternate left', [main.blocks[1].text, alts()], ['Třetí ve větvi.', []]);
  sides.at(-1)!.undo();
  eq('#618: Zpět – the alternate is back', alts(), [['t1', 'Třetí ve větvi.']]);
  sides.at(-1)!.redo();
  eq('#618: Znovu – gone again', alts(), []);
  await run('d2', edited, during);
  pickRadio('both');
  await mergeNow();
  main.alts![0].text = 'Třetí ve větvi, upravená.';
  await view.mergeRecord(findBranch(main, 'd2')!);
  await settle();
  pickRadio('branch');
  await mergeNow();
  eq('#618: an alternate the user edited stays', [main.blocks[1].text, alts()], ['Třetí ve větvi.', [['t1', 'Třetí ve větvi, upravená.']]]);
  sides.at(-1)!.undo();
  sides.at(-1)!.redo();
  eq('#618: …also after Zpět and Znovu', alts(), [['t1', 'Třetí ve větvi, upravená.']]);

  await run('c2', edited, during);
  pickRadio('branch');
  await mergeNow();
  eq('#580: „Z větve“ merged – the branch\'s text in the script, archived, said', [main.blocks[1].text, alts(), findBranch(main, 'c2')?.state, /je sloučená – změny z větve ve scénáři: 1\. Větev je archivovaná/.test(said.at(-1) ?? '')], ['Třetí ve větvi.', [], 'merged', true]);

  await run('c3', edited, during);
  pickRadio('main');
  await mergeNow();
  eq('#580: „Hlavní verze“ – not said merged, not archived', [main.blocks[1].text, alts(), findBranch(main, 'c3')?.state, /^Do scénáře se z větve/.test(said.at(-1) ?? ''), /Zpět vrátí/.test(said.at(-1) ?? '')], [T, [], 'active', true, false]);

  // The user's own tick stays over the choices and over a preview prepared again.
  await run('c4', edited);
  box().click();
  eq('#580: archiving ticked by hand', box().checked, true);
  during(main);
  await mergeNow();
  pickRadio('main');
  eq('#580: …stays ticked, the preview has the focus for its keys', [box().checked, offered(), doc.activeElement === item()], [true, ['conflict:t1'], true]);
  await mergeNow();
  eq('#580: …and is done', [findBranch(main, 'c4')?.state, /Větev je archivovaná/.test(said.at(-1) ?? '')], ['archived', true]);

  // The other parts merge by themselves: a merge that leaves the script out never merges them twice (what the main
  // version deleted since then does not come back), the script is offered again.
  {
    const k = await run('c11', (b) => (edited(b), void b.bible.entities.push({ id: 'bb1', kind: 'character', name: 'HANA' } as unknown as Project['bible']['entities'][number])));
    const has = () => main.bible.entities.some((x) => x.id === 'bb1');
    eq('#580: other parts and a conflict – not archived by itself', [box().checked, offered()], [false, ['conflict:t1']]);
    await mergeNow();
    eq('#580: …the Bible merged, the base moved with the script left as it was', [has(), findBranch(main, 'c11')?.state, (JSON.parse(files.get(k)!) as Project).branch?.mt === findBranch(main, 'c11')?.m, /Ostatní části projektu jsou sloučené/.test(said.at(-1) ?? '')], [true, 'active', true, true]);
    main.bible.entities = main.bible.entities.filter((x) => x.id !== 'bb1');
    await settle(5);
    await view.mergeRecord(findBranch(main, 'c11')!);
    await settle();
    eq('#580: …merged again: only the script offered', [offered(), /se ve větvi nezměnily/.test(doc.querySelector('.merge-dialog .mrg-other')!.textContent ?? '')], [['conflict:t1'], true]);
    pickRadio('branch');
    await mergeNow();
    eq('#580: …the item deleted meanwhile stays deleted, the text is in, archived', [has(), main.blocks[1].text, findBranch(main, 'c11')?.state], [false, 'Třetí ve větvi.', 'merged']);
    // The branch's file could not be written (#580): the next merge asks about the other parts, nothing deleted returns unseen.
    elsewhere = true;
    const hana = (b: Project) => (edited(b), void b.bible.entities.push({ id: 'bb1', kind: 'character', name: 'HANA' } as unknown as Project['bible']['entities'][number]));
    const kf = await run('c13', hana);
    pickRadio('branch');
    eq('#580: a first merge asks nothing', doc.querySelector('.merge-dialog .mrg-again'), null);
    await mergeNow();
    elsewhere = false;
    eq('#580: merged, the file not written – said that the next merge asks', [has(), (JSON.parse(files.get(kf)!) as Project).branch?.mt, /na ostatní části se zeptá/.test(said.at(-1) ?? '')], [true, undefined, true]);
    const next = async () => {
      await settle(5);
      await view.mergeRecord(findBranch(main, 'c13')!);
      await settle();
    };
    const again = () => doc.querySelector<HTMLInputElement>('.merge-dialog .mrg-again input');
    await next();
    eq('#580: the main version still has it all – no question', [offered(), again()], [[], null]);
    doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();
    main.bible.entities = main.bible.entities.filter((x) => x.id !== 'bb1');
    const m13 = findBranch(main, 'c13')?.m;
    await next();
    eq('#580: deleted since – asked, left out by default, not archived by itself', [again()?.checked, /Bible/.test(again()?.parentElement?.textContent ?? ''), box().checked], [false, true, false]);
    await mergeNow();
    eq('#580: …it does not come back, the base and the merge time stay', [has(), findBranch(main, 'c13')?.m === m13, (JSON.parse(files.get(kf)!) as Project).branch?.mt, /neslučovaly: Bible/.test(said.at(-1) ?? '')], [false, true, undefined, true]);
    // The script taken, the other parts left out: something of the branch still waits – not archived by itself, the base stays.
    main.blocks[1].text = 'Třetí od kolegy.';
    await next();
    pickRadio('branch');
    eq('#580: …the script taken, the other parts not – not archived by itself, said why', [box().checked, /Ostatní části větve se neslučují/.test(totals())], [false, true]);
    await mergeNow();
    eq('#580: …the text is in, the base stays', [main.blocks[1].text, has(), (JSON.parse(files.get(kf)!) as Project).branch?.mt], ['Třetí ve větvi.', false, undefined]);
    await next();
    again()!.click();
    eq('#580: …ticked: named among the merged parts, the focus stays', [again()?.checked, /sloučí samy: Bible/.test(doc.querySelector('.merge-dialog .mrg-other')!.textContent ?? ''), doc.activeElement === again()], [true, true, true]);
    during(main);
    await mergeNow();
    eq('#580: …ticked also after the preview is prepared again', again()?.checked, true);
    pickRadio('branch');
    await mergeNow();
    eq('#580: …merged again, the base moved', [has(), (JSON.parse(files.get(kf)!) as Project).branch?.mt === findBranch(main, 'c13')?.m, main.blocks[1].text], [true, true, 'Třetí ve větvi.']);
    // Not written and then undone (Zpět leaves the Bible merged): asked too. The same after a merge that failed.
    for (const [id, how] of [['c14', 'undo'], ['c15', 'fail']] as const) {
      elsewhere = true;
      await run(id, hana);
      pickRadio('branch');
      const ap = host.applyMerged;
      if (how === 'fail')
        host.applyMerged = (p, side) => {
          const q = clone(p);
          q.blocks[1].text = 'Nic.';
          return ap(q, side);
        };
      await mergeNow();
      host.applyMerged = ap;
      if (how === 'undo') sides.at(-1)!.undo();
      elsewhere = false;
      eq(`#580: ${how} – the record as before, the Bible merged`, [findBranch(main, id)?.m, findBranch(main, id)?.state, has()], [undefined, 'active', true]);
      main.bible.entities = main.bible.entities.filter((x) => x.id !== 'bb1');
      await view.mergeRecord(findBranch(main, id)!);
      await settle();
      eq(`#580: ${how} – deleted since, asked`, again()?.checked, false);
      await mergeNow();
      eq(`#580: ${how} – it does not come back`, has(), false);
    }
    // Another part would be asked about after a colleague's change: the tick was not for it.
    await view.mergeRecord(findBranch(main, 'c15')!);
    await settle();
    again()!.click();
    main.blocks[1].text = 'Kolega.';
    {
      const b15 = JSON.parse(files.get('local:/projekty/c15.aidraft.json')!) as Project;
      eq('#580: the branch names only the Bible', [again()!.checked, /: Bible\./.test(again()!.parentElement!.textContent ?? ''), b15.meta.title === main.meta.title], [true, true, true]);
    }
    await mergeNow();
    eq('#580: the same parts – the tick stays', again()?.checked, true);
    doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();
    {
      const key = 'local:/projekty/c15.aidraft.json';
      const b15 = JSON.parse(files.get(key)!) as Project;
      b15.meta.title = 'Název z větve';
      files.set(key, JSON.stringify(b15));
      const old = main.meta.title;
      main.meta.title = 'Název z větve';
      await view.mergeRecord(findBranch(main, 'c15')!);
      await settle();
      again()!.click();
      main.meta.title = old;
      await mergeNow();
      eq('#580: another part to ask about – asked again, not ticked', [again()?.checked, /Titulní strana/.test(again()?.parentElement?.textContent ?? '')], [false, true]);
      doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();
    }
    // A click while the merge is running: the box shows what is used.
    await view.mergeRecord(findBranch(main, 'c15')!);
    await settle();
    const keepV = host.keepVersion;
    let shown: boolean | undefined;
    host.keepVersion = async () => (again()!.click(), (shown = again()!.checked), true);
    await mergeNow();
    host.keepVersion = keepV;
    eq('#580: ticked while merging – not taken, not shown', [shown, has()], [false, false]);
    // A choice clicked while the merge is running changes nothing.
    {
      await run('c16', edited);
      pickRadio('branch');
      const kv = host.keepVersion;
      let at: boolean | undefined;
      host.keepVersion = async () => (pickRadio('main'), (at = item().querySelector<HTMLInputElement>('input[value="branch"]')!.checked), true);
      await mergeNow();
      host.keepVersion = kv;
      eq('#580: a choice clicked while merging – not taken, not shown', [at, main.blocks[1].text], [true, 'Třetí ve větvi.']);
    }
    // Deleted in the main version, „Obojí“: the message says where the alternate is.
    await run('c17', edited);
    doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();
    main.blocks = main.blocks.filter((x) => x.id !== 't1');
    await view.mergeRecord(findBranch(main, 'c17')!);
    await settle();
    pickRadio('both');
    await mergeNow();
    eq('#580: the alternate of a deleted paragraph – where it is said', [/v části Bez odstavce/.test(said.at(-1) ?? ''), alts()], [true, [['t1', 'Třetí ve větvi.']]]);
    // Everything of the script refused: not archived either, though the other parts are merged.
    await run('c12', (b) => (edited(b), void (b.meta.title = 'Jiný název')));
    pickRadio('main');
    eq('#580: only the other parts taken – not archived by itself', box().checked, false);
    doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();
  }

  // One of the changes taken, the other an alternate.
  await run('c5', (b) => (edited(b), void (b.blocks[2].text = 'Čtvrtý ve větvi.')));
  eq('#580: a change and a conflict – sum, not archived', [totals().startsWith('Po sloučení: změny z větve ve scénáři: 1, jen jako alternativa: 1.'), box().checked, out('t2')], [true, false, 'Ve scénáři bude: „Čtvrtý ve větvi.“']);
  item('t2').dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
  eq('#580: the refused change says the main text', out('t2'), 'Ve scénáři bude: „Čtvrtý.“');
  [...doc.querySelectorAll<HTMLButtonElement>('.merge-dialog button')].find((x) => x.textContent === 'Přijmout vše')!.click();
  eq('#580: „Přijmout vše“ shows both again', [out('t2'), /alternativa odstavce/.test(out() ?? '')], ['Ve scénáři bude: „Čtvrtý ve větvi.“', true]);
  doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();

  // The merge did not get into the project: no success, the branch as it was, its file not written.
  const apply = host.applyMerged;
  for (const [id, lose] of [
    ['c6', (p: Project) => void (p.blocks[1].text = T)],
    ['c7', (p: Project) => void delete p.alts],
  ] as const) {
    await run(id, edited, during);
    pickRadio(id === 'c6' ? 'branch' : 'both');
    host.applyMerged = (p, side) => {
      const q = clone(p);
      lose(q);
      return apply(q, side);
    };
    const w = writes;
    box().checked || box().click();
    await mergeNow();
    host.applyMerged = apply;
    eq(`#580: the chosen text not in the project (${id}) – said, not merged, not archived, the base not moved`, [/se nepovedlo celé: 1 z 1/.test(said.at(-1) ?? ''), findBranch(main, id)?.state, findBranch(main, id)?.m, writes - w], [true, 'active', undefined, 0]);
    sides.at(-1)!.undo();
    sides.at(-1)!.redo();
    eq(`#580: …Zpět and Znovu keep it so (${id})`, [findBranch(main, id)?.state, findBranch(main, id)?.m], ['active', undefined]);
  }

  // The merge breaks off in the middle: said, the branch as it was.
  {
    await run('c9', edited, during);
    pickRadio('branch');
    const quiet = console.error;
    console.error = () => undefined;
    host.applyMerged = (p, side) => {
      apply(p, side);
      throw new Error('kreslení');
    };
    await mergeNow();
    host.applyMerged = apply;
    console.error = quiet;
    eq('#580: an error while applying – said, not merged, not archived', [/se nepovedlo celé\. Větev se neoznačila/.test(said.at(-1) ?? ''), findBranch(main, 'c9')?.state, findBranch(main, 'c9')?.m], [true, 'active', undefined]);
  }
  // „Zrušit“ while the version before is being saved; a key held down.
  {
    await run('c10', edited);
    const keep = host.keepVersion;
    host.keepVersion = async () => (doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close(), true);
    pickRadio('branch');
    await mergeNow();
    host.keepVersion = keep;
    eq('#580: closed while the version is saved – nothing merged', [main.blocks[1].text, findBranch(main, 'c10')?.state], ['Třetí od kolegy.', 'active']);
    await view.mergeRecord(findBranch(main, 'c10')!);
    await settle();
    pickRadio('branch');
    item().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, repeat: true, bubbles: true }));
    await settle();
    eq('#580: Ctrl+Enter held down does not merge', main.blocks[1].text, 'Třetí od kolegy.');
    item().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await settle();
    eq('#580: …pressed does', main.blocks[1].text, 'Třetí ve větvi.');
  }
  // The sentences of the other kinds of changes.
  {
    const a = B('x', 'action', 'Text.');
    const long = 'a'.repeat(300);
    const T2 = (it: object, c: Choice) => outcomeText({ key: 'k', id: 'x', scene: '', ...it } as MergeItem, c);
    eq('#580: the sentences', [
      T2({ kind: 'move', main: a, branch: a }, 'accept'),
      T2({ kind: 'move', main: a, branch: a }, 'reject'),
      T2({ kind: 'del', main: a }, 'accept'),
      T2({ kind: 'add', branch: a }, 'reject'),
      T2({ kind: 'conflict', conflict: 'mainDeleted', branch: a }, 'both'),
      T2({ kind: 'conflict', conflict: 'branchDeleted', main: a }, 'both'),
      T2({ kind: 'conflict', conflict: 'both', main: a, branch: { ...a, type: 'dialogue' } }, 'both'),
      T2({ kind: 'chg', main: a, branch: { ...a, synopsis: 'S', color: 'red' } }, 'reject'),
      T2({ kind: 'add', branch: B('x', 'image', '') }, 'accept'),
      T2({ kind: 'chg', main: B('x', 'action', `${long}1`), branch: B('x', 'action', `${long}2`) }, 'accept'),
    ], [
      'Ve scénáři bude na místě podle větve.',
      'Ve scénáři zůstane na místě podle hlavní verze.',
      'Ve scénáři odstavec nebude.',
      'Ve scénáři odstavec nebude.',
      'Ve scénáři odstavec nebude. Text z větve ve scénáři nebude, uloží se jako alternativa odstavce: „Text.“',
      'Ve scénáři bude: „Text.“',
      'Ve scénáři bude: „Text.“ (typ Akce). Text z větve ve scénáři nebude, uloží se jako alternativa odstavce: „Text.“ (typ Dialog).',
      'Ve scénáři bude: „Text.“ Podle hlavní verze bude i: synopse, barva.',
      'Ve scénáři bude: obrázek bez popisku.',
      `Ve scénáři bude: „${long}2“.`,
    ]);
  }

  // A text too long for an alternate would be cut: refused, nothing merged.
  await run('c8', (b) => void (b.blocks[1].text = 'x'.repeat(50_001)));
  await mergeNow();
  eq('#580: a text too long for an alternate – refused, the preview stays', [/sloučení neproběhlo/.test(said.at(-1) ?? ''), main.alts ?? [], findBranch(main, 'c8')?.state, doc.querySelector<HTMLDialogElement>('.merge-dialog')!.open], [true, [], 'active', true]);
  doc.querySelector<HTMLDialogElement>('.merge-dialog')!.close();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
