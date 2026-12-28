// Merging a branch into its main version (#358, D-179): the script by paragraph (changed, added, deleted, moved –
// accepted by default, each can be rejected), conflicts (both changed, one deleted what the other changed) kept
// as the main version's text with the branch's as an alternate – never a marker, never a record of the list –
// or chosen; the other parts merged by merge3 as they are (named in the preview); the main version's own edits
// and its branch records never lost; nothing of the branch's link comes along.
import { applyMerge, choicesOf, defaultChoice, itemsSummary, keptChoices, notMerged, otherChanges, outcomeOf, partBase, planAgain, planMerge, usedChoices, type Choice, type MergePlan } from '../src/branchmerge';
import { readFileSync } from 'node:fs';
import { findMarkers } from '../src/conflicts';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const base = (): Project =>
  normalizeProject(
    clone(
      newProject([
        B('s1', 'scene', 'INT. BYT – NOC'),
        B('a1', 'action', 'Petr vejde do pokoje a rozhlédne se.'),
        B('c1', 'character', 'PETR'),
        B('d1', 'dialogue', 'Je tu někdo? Haló, ozvěte se.'),
        B('a2', 'action', 'Nikdo neodpovídá.'),
        B('s2', 'scene', 'EXT. ULICE – DEN'),
        B('a3', 'action', 'Prší.'),
      ]),
    ),
  );
const ids = (p: Project) => p.blocks.map((b) => b.id);
const text = (p: Project, id: string) => p.blocks.find((b) => b.id === id)?.text;
const set = (p: Project, id: string, t: string) => {
  p.blocks.find((b) => b.id === id)!.text = t;
};
const plan = (b: Project, m: Project, br: Project) => planMerge(b, m, br, 'Varianta', { now: '2026-12-22T10:00:00.000Z', by: 'Test' });
const pick = (pl: MergePlan, c: Record<string, Choice>) => applyMerge(pl, new Map(Object.entries(c)), 1000, () => 'alt-new');
const kinds = (pl: MergePlan) => pl.items.map((x) => `${x.kind}${x.conflict ? `/${x.conflict}` : ''}:${x.id}`);
const noMarkers = (p: Project) => p.blocks.every((b) => !findMarkers(b.text).length);

// ---- only the branch changed: changes by paragraph, accepted or rejected
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(br, 'a1', 'Petr vtrhne do pokoje a rozhlédne se.');
  br.blocks.splice(3, 0, B('n1', 'parenthetical', '(šeptem)'));
  br.blocks.splice(br.blocks.findIndex((x) => x.id === 'a3'), 1);
  const pl = plan(b0, main, br);
  eq('the changes, in the script’s order', kinds(pl), ['chg:a1', 'add:n1', 'del:a3']);
  eq('…in their scenes', pl.items.map((x) => x.scene), ['INT. BYT – NOC', 'INT. BYT – NOC', 'EXT. ULICE – DEN']);
  eq('the summary', itemsSummary(pl.items), 'změněno 1, přidáno 1, smazáno 1');
  eq('defaults: accept', pl.items.map(defaultChoice), ['accept', 'accept', 'accept']);
  const all = pick(pl, {});
  eq('all accepted = the branch’s script', [ids(all), text(all, 'a1')], [ids(br), text(br, 'a1')]);
  const none = pick(pl, { 'chg:a1': 'reject', 'add:n1': 'reject', 'del:a3': 'reject' });
  eq('all rejected = the main version’s script', none.blocks, main.blocks);
  const some = pick(pl, { 'add:n1': 'reject' });
  eq('one rejected: the others stay accepted', [ids(some), text(some, 'a1')], [['s1', 'a1', 'c1', 'd1', 'a2', 's2'], text(br, 'a1')]);
  eq('the plan is not changed by applying', kinds(pl), ['chg:a1', 'add:n1', 'del:a3']);
}

// ---- the main version's own edits stay; the same edit on both sides is no change
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(main, 's1', 'INT. BYT – VEČER');
  set(br, 'a1', 'Petr vtrhne do pokoje a rozhlédne se.');
  set(main, 'a2', 'Ticho.');
  set(br, 'a2', 'Ticho.');
  const pl = plan(b0, main, br);
  eq('only the branch’s own change is listed', kinds(pl), ['chg:a1']);
  const out = pick(pl, {});
  eq('the main version’s heading stays, the branch’s action comes', [text(out, 's1'), text(out, 'a1'), text(out, 'a2')], ['INT. BYT – VEČER', 'Petr vtrhne do pokoje a rozhlédne se.', 'Ticho.']);
  eq('nothing to merge when the branch is the base', plan(b0, main, clone(b0)).items, []);
}

// ---- a conflict: both changed the same paragraph differently
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(main, 'd1', 'Je tu vůbec někdo? Haló, ozvěte se.');
  set(br, 'd1', 'Je tu snad někdo? Haló, ozvěte se.');
  const pl = plan(b0, main, br);
  eq('a conflict item', kinds(pl), ['conflict/both:d1']);
  eq('its choices, both by default', [choicesOf(pl.items[0]), defaultChoice(pl.items[0])], [['both', 'main', 'branch'], 'both']);
  eq('the main version’s and the branch’s text', [pl.items[0].main?.text, pl.items[0].branch?.text], [text(main, 'd1'), text(br, 'd1')]);
  eq('no marker in the script, no record of the script in the list', [noMarkers(pl.result), (pl.result.mergeConflicts ?? []).filter((c) => c.place?.col === 'blocks').length], [true, 0]);
  const both = pick(pl, {});
  eq('both: the main version’s text, the branch’s as an alternate (from the branch)', [text(both, 'd1'), both.alts], [
    text(main, 'd1'),
    [{ id: 'alt-new', b: 'd1', type: 'dialogue', text: text(br, 'd1'), at: 1000, o: 0, src: { k: 'merge', l: 'Varianta' } }],
  ]);
  const fromBranch = pick(pl, { 'conflict:d1': 'branch' });
  eq('branch: the branch’s text, no alternate', [text(fromBranch, 'd1'), fromBranch.alts ?? []], [text(br, 'd1'), []]);
  {
    // #618: the same branch merged again after „Obojí“: „Z větve“ takes the alternate with the same text away.
    const again = (change: (p: Project) => void, c: Choice = 'branch', b = br) => {
      const m = clone(both);
      change(m);
      return pick(plan(b0, m, b), { 'conflict:d1': c });
    };
    const left = (p: Project) => (p.alts ?? []).map((a) => a.id);
    const keep = (change: (a: NonNullable<Project['alts']>[number]) => void) => left(again((p) => change(p.alts![0])));
    const gone = again(() => {});
    eq('#618: „Z větve“ – the text in the script, its alternate gone', [text(gone, 'd1'), left(gone)], [text(br, 'd1'), []]);
    eq('#618: „Obojí“ and „Hlavní verze“ keep it, once', [left(again(() => {}, 'both')), left(again(() => {}, 'main'))], [['alt-new'], ['alt-new']]);
    eq('#618: an edited alternate, another type, another formatting stay', [keep((a) => (a.text += ' ')), keep((a) => (a.type = 'action')), keep((a) => (a.fm = [{ s: 0, e: 2, k: 'bold' }]))], [['alt-new'], ['alt-new'], ['alt-new']]);
    eq('#618: another branch\'s, the user\'s own, another paragraph\'s stay', [keep((a) => (a.src = { k: 'merge', l: 'Jiná' })), keep((a) => delete a.src), keep((a) => (a.src = { k: 'x', l: 'Varianta' })), keep((a) => (a.b = 'a1'))], [['alt-new'], ['alt-new'], ['alt-new'], ['alt-new']]);
    const rec = (id: string) => ({ id, name: 'Varianta', at: 1, state: 'active' as const, st: 1 });
    const linked = { ...clone(br), branch: { id: 'b1', name: 'Varianta', of: 'Film', at: 1, base: '' } };
    eq('#618: two branches of one name – not known which: it stays; one – gone', [left(again((p) => (p.branches = [rec('b1'), rec('b2')]), 'branch', linked)), left(again((p) => (p.branches = [rec('b1')]), 'branch', linked))], [['alt-new'], []]);
    eq('#618: a branch the project does not know, its own one has the same name: it stays', left(again((p) => (p.branches = [rec('b2')]), 'branch', linked)), ['alt-new']);
    eq('#618: only the one of this branch goes', left(again((p) => p.alts!.push({ ...p.alts![0], id: 'x2', text: 'Moje.', o: 1 }))), ['x2']);
    // The alternate has the very text of the script, the branch has another one by now: only „Z větve“ takes anything.
    const next = clone(br);
    set(next, 'd1', 'Je tu ještě někdo? Haló, ozvěte se.');
    const used = (c: Choice) => left(again((p) => set(p, 'd1', text(br, 'd1')!), c, next)).includes('alt-new');
    eq('#618: „Hlavní verze“ and „Obojí“ never take an alternate away', [used('main'), used('both')], [true, true]);
    // A footnote: the same – gone, its text edited in the alternate – stays.
    const nb = clone(br);
    nb.textMarks = [{ blockId: 'd1', start: 3, end: 4, kind: 'footnote', note: { id: 'fn1', text: 'Viz archiv' } }];
    const nboth = pick(plan(b0, main, nb), {});
    const noted = (t: string) => {
      const m = clone(nboth);
      m.alts![0].fm![0].n!.text = t;
      return left(pick(plan(b0, m, nb), { 'conflict:d1': 'branch' }));
    };
    eq('#618: a footnote – the same, edited in the alternate', [noted('Viz archiv'), noted('Viz knihovna')], [[], ['alt-new']]);
    // Formatting the same in the script and the alternate.
    const fb = clone(br);
    fb.textMarks = [{ blockId: 'd1', start: 0, end: 2, kind: 'bold' }];
    const fboth = pick(plan(b0, main, fb), {});
    eq('#618: formatted the same – gone too', [fboth.alts?.[0]?.fm?.length, left(pick(plan(b0, fboth, fb), { 'conflict:d1': 'branch' }))], [1, []]);
    // A paragraph the main version deleted: its alternate has no paragraph until „Z větve“ returns it.
    const cut = clone(b0);
    cut.blocks = cut.blocks.filter((x) => x.id !== 'd1');
    const cutBoth = pick(plan(b0, cut, br), {});
    const cutBranch = pick(plan(b0, cutBoth, br), { 'conflict:d1': 'branch' });
    eq('#618: deleted in the main version – the paragraph back, no alternate', [cutBoth.alts?.length, text(cutBranch, 'd1'), left(cutBranch)], [1, text(br, 'd1'), []]);
  }
  const fromMain = pick(pl, { 'conflict:d1': 'main' });
  eq('main: the main version’s text, no alternate', [text(fromMain, 'd1'), fromMain.alts ?? []], [text(main, 'd1'), []]);
  // An alternate the paragraph had already: the new one goes after it.
  const withAlt = clone(main);
  withAlt.alts = [{ id: 'x1', b: 'd1', type: 'dialogue', text: 'Starší.', at: 1, o: 0 }];
  const out = pick(plan(b0, withAlt, br), {});
  eq('after the paragraph’s alternates', out.alts!.map((a) => `${a.id}:${a.o}`), ['x1:0', 'alt-new:1']);
}

// ---- one side deleted what the other changed
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(main, 'a1', 'Petr opatrně vejde do pokoje.');
  br.blocks = br.blocks.filter((x) => x.id !== 'a1');
  const pl = plan(b0, main, br);
  eq('deleted in the branch, changed here: a conflict', kinds(pl), ['conflict/branchDeleted:a1']);
  eq('default keeps the main version’s paragraph at its place', ids(pick(pl, {})), ids(main));
  eq('branch: deleted here too', ids(pick(pl, { 'conflict:a1': 'branch' })).includes('a1'), false);
  eq('no record of it left in the list', (pl.result.mergeConflicts ?? []).filter((c) => c.place?.item === 'a1' && c.place.field === 'text').length, 0);

  const m2 = clone(b0);
  const b2 = clone(b0);
  m2.blocks = m2.blocks.filter((x) => x.id !== 'a2');
  set(b2, 'a2', 'Nikdo neodpovídá. Jen hodiny tikají.');
  const pl2 = plan(b0, m2, b2);
  eq('deleted here, changed in the branch: a conflict', kinds(pl2), ['conflict/mainDeleted:a2']);
  const kept = pick(pl2, {});
  eq('default: stays deleted, the branch’s text kept as an alternate without a paragraph', [ids(kept).includes('a2'), kept.alts?.map((a) => [a.b, a.text])], [false, [['a2', 'Nikdo neodpovídá. Jen hodiny tikají.']]]);
  const back = pick(pl2, { 'conflict:a2': 'branch' });
  eq('branch: back at its place', ids(back), ['s1', 'a1', 'c1', 'd1', 'a2', 's2', 'a3']);
  eq('main: stays deleted, nothing kept', [ids(pick(pl2, { 'conflict:a2': 'main' })).includes('a2'), pick(pl2, { 'conflict:a2': 'main' }).alts ?? []], [false, []]);
}

// ---- a move
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  const a3 = br.blocks.splice(6, 1)[0];
  br.blocks.splice(1, 0, a3);
  const pl = plan(b0, main, br);
  eq('a moved paragraph', kinds(pl), ['move:a3']);
  eq('accepted: where the branch has it', ids(pick(pl, {})), ids(br));
  eq('rejected: back where it was', ids(pick(pl, { 'move:a3': 'reject' })), ids(main));
}

// ---- the other parts: merged as they are, named in the preview
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  br.bible.entities.push({ id: 'e1', kind: 'character', category: '', aliases: [], images: [], updatedAt: 0, name: 'Petr', description: 'Hlavní postava.', scenes: [] } as never);
  main.budget.currency = 'EUR';
  const pl = plan(b0, normalizeProject(clone(main)), normalizeProject(clone(br)));
  eq('the script did not change', pl.items, []);
  eq('Bible named as changed in the branch', pl.other, ['Bible']);
  const out = pick(pl, {});
  eq('the branch’s Bible entry and the main version’s currency both kept', [out.bible.entities.map((x) => x.id), out.budget.currency], [['e1'], 'EUR']);
  eq('otherChanges: nothing changed = none', otherChanges(b0, clone(b0)), []);
}

// ---- the link and the records never come along
{
  const b0 = base();
  const main = clone(b0);
  main.branches = [{ id: 'v1', name: 'Varianta', at: 1, state: 'active', st: 1 }];
  const br = clone(b0);
  br.branch = { id: 'v1', name: 'Varianta', of: 'Film', at: 1, base: '{}' };
  br.branches = [{ id: 'sub', name: 'Pod-větev', at: 2, state: 'active', st: 2 }];
  set(br, 'a3', 'Leje.');
  const pl = plan(b0, main, br);
  const out = pick(pl, {});
  eq('no link in the main version, its records unchanged', [out.branch, out.branches], [undefined, main.branches]);
  eq('the inputs are left as they were', [br.branch?.id, main.branches?.length], ['v1', 1]);
}

// ---- revision marks follow the paragraph's version
{
  const b0 = base();
  const rev = { id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-12-22', locked: false };
  b0.revisions.list = [rev];
  const main = clone(b0);
  const br = clone(b0);
  set(br, 'a1', 'Petr vtrhne do pokoje.');
  br.revisions.marks.a1 = { m: [[0, 5, 'r1']] };
  const pl = plan(b0, main, br);
  eq('accepted: the branch’s marks', !!pick(pl, {}).revisions.marks.a1, true);
  eq('rejected: none (the main version had none)', pick(pl, { 'chg:a1': 'reject' }).revisions.marks.a1, undefined);
}

// ---- marks of paragraphs not in the script (#835): the main version's stay as they were, so do those of what is in the stash
{
  const b0 = base();
  b0.revisions.list = [{ id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-12-22', locked: false }];
  b0.revisions.marks = { a3: { m: [[0, 4, 'r1']] }, pryc: { m: [[0, 2, 'r1']] } };
  const main = clone(b0);
  main.stash = { items: [{ id: 'i1', title: '', at: 1, o: 0, omit: 's9', heading: 'INT. LES' }], paras: [{ id: 'q1', s: 'i1', type: 'action', text: 'Sova.', o: 0 }] };
  main.revisions.marks['stash:q1'] = { m: [[0, 4, 'r1']] };
  main.revisions.marks['stash:i1'] = { m: [[5, 8, 'r1']] };
  main.revisions.marks['stash:nic'] = { m: [[0, 1, 'r1']] };
  const br = clone(b0);
  br.blocks.splice(br.blocks.findIndex((x) => x.id === 'a3'), 1);
  delete br.revisions.marks.pryc;
  const got = pick(plan(b0, main, br), {});
  eq('a paragraph the merge deletes keeps its marks for Zpět, one gone before too', [text(got, 'a3'), got.revisions.marks.a3, got.revisions.marks.pryc], [undefined, { m: [[0, 4, 'r1']] }, { m: [[0, 2, 'r1']] }]);
  eq('what is in the stash keeps its marks, of what is not nothing stays', Object.keys(got.revisions.marks).filter((x) => x.startsWith('stash:')).sort(), ['stash:i1', 'stash:q1']);
  // The next base: the stash is the branch's, with its marks.
  const old = clone(b0);
  old.revisions.marks['stash:old'] = { m: [[0, 1, 'r1']] };
  eq('the next base: the marks of the branch’s stash', Object.keys(partBase(old, main).revisions.marks).filter((x) => x.startsWith('stash:')).sort(), ['stash:i1', 'stash:nic', 'stash:q1']);
}

// ---- the formatting of the text (#353) follows the paragraph's version
{
  const b0 = base();
  const main = clone(b0);
  main.textMarks = [{ blockId: 'a1', start: 0, end: 4, kind: 'italic' }];
  const br = clone(b0);
  set(br, 'a1', 'Petr vtrhne do pokoje a rozhlédne se.');
  br.textMarks = [{ blockId: 'a1', start: 5, end: 12, kind: 'bold' }];
  const pl = plan(b0, main, br);
  const acc = pick(pl, {});
  // Both added formatting to the paragraph: merged as merge3 merges it (the main version's italics stay).
  eq('accepted: the formatting of both, merged', acc.textMarks?.filter((m) => m.blockId === 'a1').map((m) => m.kind).sort(), ['bold', 'italic']);
  eq('rejected: the main version’s', pick(pl, { 'chg:a1': 'reject' }).textMarks?.map((m) => `${m.blockId}:${m.kind}`), ['a1:italic']);
  const m2 = clone(main);
  set(m2, 'a1', 'Petr opatrně vejde do pokoje a rozhlédne se.');
  const b2 = clone(br);
  set(b2, 'a1', 'Petr vtrhne do pokoje a hned se rozhlédne.');
  const pl2 = plan(b0, m2, b2);
  eq('a conflict kept both: the main version’s formatting', [kinds(pl2), pick(pl2, {}).textMarks?.map((m) => m.kind)], [['conflict/both:a1'], ['italic']]);
  eq('…from the branch: the branch’s', pick(pl2, { 'conflict:a1': 'branch' }).textMarks?.map((m) => m.kind), ['bold']);
}

// ---- the plan keeps its own copies: a later change of the open project changes nothing of it
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(br, 'a1', 'Petr vtrhne do pokoje.');
  const pl = plan(b0, main, br);
  set(main, 'a3', 'Sněží.');
  br.blocks.pop();
  eq('the plan’s main version and branch are copies', [text(pl.main, 'a3'), ids(pl.branch).includes('a3')], ['Prší.', true]);
}

// ---- deletions: the first paragraph, several at one place in their order
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  br.blocks = br.blocks.filter((x) => x.id !== 's1');
  const pl = plan(b0, main, br);
  eq('the first paragraph deleted', kinds(pl), ['del:s1']);
  eq('…rejected: back at the start', ids(pick(pl, { 'del:s1': 'reject' })), ids(main));
  const b1 = clone(br);
  set(b1, 'a3', 'Leje.');
  eq('…listed before the changes after it', kinds(plan(b0, clone(b0), b1)), ['del:s1', 'chg:a3']);
  const b2 = clone(b0);
  b2.blocks = b2.blocks.filter((x) => x.id !== 'd1' && x.id !== 'a2');
  const pl2 = plan(b0, clone(b0), b2);
  eq('two deleted at one place: in the main version’s order', kinds(pl2), ['del:d1', 'del:a2']);
  eq('…both rejected: in their order', ids(pick(pl2, { 'del:d1': 'reject', 'del:a2': 'reject' })), ids(b0));
}

// ---- moved up over more than one, the other version deleted it or one of those passed by (#577)
{
  const b0 = base();
  const up = (p: Project) => void p.blocks.splice(1, 0, p.blocks.splice(6, 1)[0]); // a3 right under the first scene
  const del = (id: string) => (p: Project) => void p.blocks.splice(p.blocks.findIndex((x) => x.id === id), 1);
  const both = (m: (p: Project) => void, b: (p: Project) => void) => {
    const [main, br] = [clone(b0), clone(b0)];
    m(main);
    b(br);
    const pl = plan(b0, main, br);
    return [kinds(pl), ids(pick(pl, {}))];
  };
  const without = ['s1', 'a3', 'a1', 'c1', 'd1', 's2'];
  eq('moved up in the branch, deleted in the main version: stays deleted', both(del('a3'), up)[1], ['s1', 'a1', 'c1', 'd1', 'a2', 's2']);
  eq('moved up in the main version, deleted in the branch: decided in the preview', both(up, del('a3'))[0], ['conflict/branchDeleted:a3']);
  eq('moved up in the branch, one passed by deleted in the main version', both(del('a2'), up), [['move:a3'], without]);
  eq('moved up in the main version, one passed by deleted in the branch', both(up, del('a2')), [['del:a2'], without]);
}

// ---- a paragraph changed and moved: both rejected = the main version's
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  const a3 = br.blocks.splice(6, 1)[0];
  a3.text = 'Leje jako z konve.';
  br.blocks.splice(1, 0, a3);
  const pl = plan(b0, main, br);
  eq('changed and moved: two items', kinds(pl).sort(), ['chg:a3', 'move:a3']);
  const none = pick(pl, { 'chg:a3': 'reject', 'move:a3': 'reject' });
  eq('…both rejected: the main version’s script', none.blocks, main.blocks);
}

// ---- a conflict: revision marks of the chosen version; the rest of the paragraph as merged
{
  const b0 = base();
  b0.revisions.list = [{ id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-12-22', locked: false }];
  const main = clone(b0);
  const br = clone(b0);
  set(main, 's1', 'INT. BYT – VEČER');
  main.revisions.marks.s1 = { m: [[0, 3, 'r1']] };
  set(br, 's1', 'INT. BYT – RÁNO');
  br.blocks.find((x) => x.id === 's1')!.synopsis = 'Petr přichází.';
  const pl = plan(b0, main, br);
  eq('a conflict of the heading', kinds(pl), ['conflict/both:s1']);
  const both = pick(pl, {});
  eq('both: the main version’s marks, the branch’s synopsis kept', [both.revisions.marks.s1, both.blocks[0].synopsis], [main.revisions.marks.s1, 'Petr přichází.']);
  const fromBranch = pick(pl, { 'conflict:s1': 'branch' });
  eq('branch: its text, no marks (it had none), the synopsis kept', [text(fromBranch, 's1'), fromBranch.revisions.marks.s1, fromBranch.blocks[0].synopsis], ['INT. BYT – RÁNO', undefined, 'Petr přichází.']);
}

// ---- merged again: the same alternate is not added twice
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(main, 'd1', 'Je tu vůbec někdo?');
  set(br, 'd1', 'Je tu snad někdo?');
  const once = pick(plan(b0, main, br), {});
  const twice = pick(plan(b0, once, br), {});
  eq('one alternate after two merges', twice.alts?.filter((a) => a.b === 'd1').map((a) => a.text), ['Je tu snad někdo?']);
}

// ---- many conflicts: every one decided in the preview (no limit of the list), never a marker
{
  const many = Array.from({ length: 260 }, (_, i) => B(`p${i}`, 'action', `Odstavec číslo ${i}.`));
  const b0 = normalizeProject(clone(newProject([B('s1', 'scene', 'INT. BYT – NOC'), ...many])));
  const main = clone(b0);
  const br = clone(b0);
  for (let i = 0; i < 260; i++) {
    set(main, `p${i}`, `Odstavec hlavní ${i}.`);
    set(br, `p${i}`, `Odstavec větve ${i}.`);
  }
  const pl = plan(b0, main, br);
  eq('260 conflicts, all items', pl.items.filter((x) => x.kind === 'conflict').length, 260);
  eq('…no marker, no record of the script', [noMarkers(pick(pl, {})), (pl.result.mergeConflicts ?? []).filter((c) => c.place?.col === 'blocks' || c.kind === 'summary').length], [true, 0]);
}

// ---- a split paragraph changed on the other side: never a marker in the script, nothing lost
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  const i = main.blocks.findIndex((x) => x.id === 'd1');
  main.blocks.splice(i, 1, B('d1', 'dialogue', 'Je tu někdo?'), B('d9', 'dialogue', 'Haló, ozvěte se.'));
  set(br, 'd1', 'Je tu někdo? Haló, ozvěte se! Prosím.');
  const pl = plan(b0, main, br);
  const out = pick(pl, {});
  const all = [...out.blocks.map((x) => x.text), ...(out.alts ?? []).map((a) => a.text)].join(' ');
  eq('no marker; the branch’s words kept (script or alternate)', [noMarkers(out), all.includes('Prosím')], [true, true]);
}

// ---- #580: what a choice does, and whether the project has it after the merge
{
  const b0 = base();
  const main = clone(b0);
  const br = clone(b0);
  set(main, 'd1', 'Je tu vůbec někdo? Haló, ozvěte se.');
  set(br, 'd1', 'Je tu snad někdo? Haló, ozvěte se.');
  br.blocks = br.blocks.filter((x) => x.id !== 'a3');
  const pl = plan(b0, main, br);
  const missing = (c: Record<string, Choice>, change: (p: Project) => void = () => undefined) => {
    const ch = new Map(Object.entries(c));
    const merged = applyMerge(pl, ch, 1000, () => 'alt-new');
    const now = clone(merged);
    change(now);
    return notMerged(pl, ch, merged, now).map((x) => x.key);
  };
  const cf = pl.items[0];
  eq('#580: outcomes of a conflict', (['both', 'main', 'branch'] as Choice[]).map((c) => outcomeOf(cf, c)), ['alt', 'main', 'script']);
  eq('#580: a paragraph the branch deleted has no alternate', outcomeOf({ ...cf, conflict: 'branchDeleted' }, 'both'), 'main');
  eq('#580: …nor a whole without a text of the branch to keep', outcomeOf({ ...cf, parts: { main: [], branch: [], alts: [] } }, 'both'), 'main');
  eq('#580: accepted / rejected', [outcomeOf(pl.items[1], 'accept'), outcomeOf(pl.items[1], 'reject')], ['script', 'main']);
  eq('#580: merged as chosen – nothing missing', [missing({}), missing({ 'conflict:d1': 'branch' }), missing({ 'conflict:d1': 'main', 'del:a3': 'reject' })], [[], [], []]);
  eq('#580: only spaces differ – nothing missing', missing({ 'conflict:d1': 'branch' }, (p) => set(p, 'd1', 'Je tu snad  někdo?\u00a0Haló, ozvěte se. ')), []);
  eq('#580: the script without the chosen text', missing({ 'conflict:d1': 'branch' }, (p) => set(p, 'd1', text(main, 'd1')!)), ['conflict:d1']);
  eq('#580: another type', missing({ 'conflict:d1': 'branch' }, (p) => void (p.blocks.find((x) => x.id === 'd1')!.type = 'action')), ['conflict:d1']);
  eq('#580: the alternate missing', missing({}, (p) => void (p.alts = [])), ['conflict:d1']);
  eq('#580: a deleted paragraph still there', missing({}, (p) => void p.blocks.push(B('a3', 'action', 'Prší.'))), ['del:a3']);
  eq('#580: an alternate keeps the branch\'s formatting and footnotes', (() => {
    const fb = clone(br);
    fb.textMarks = [{ blockId: 'd1', start: 0, end: 2, kind: 'bold' }, { blockId: 'd1', start: 4, end: 5, kind: 'footnote', note: { id: 'n1', text: 'Pozn.' } }];
    return applyMerge(plan(b0, main, fb), new Map(), 1000, () => 'alt-new').alts?.[0]?.fm;
  })(), [{ s: 0, e: 2, k: 'bold' }, { s: 4, e: 5, k: 'footnote', n: { id: 'n1', text: 'Pozn.' } }]);
  {
    const mv = clone(b0);
    mv.blocks.push(mv.blocks.splice(1, 1)[0]);
    const pm = plan(b0, clone(b0), mv);
    const merged = applyMerge(pm, new Map());
    eq('#580: a move – at its place, and not', [pm.items.map((x) => x.kind), notMerged(pm, new Map(), merged, clone(merged)).length, notMerged(pm, new Map(), merged, b0).length], [['move'], 0, 1]);
    const pics = [clone(b0), clone(b0)];
    pics.forEach((p, i) => p.blocks.push({ id: 'i1', type: 'image', text: '', img: { src: i ? 's:bbb' : 's:aaa', w: 10, h: 10 } }));
    eq('#580: a picture changed in the branch is listed', kinds(plan(pics[0], clone(pics[0]), pics[1])), ['chg:i1']);
  }
  {
    // The plan made again after a change of the main version: the same decision, also over a change / a conflict.
    const b1 = clone(b0);
    set(b1, 'd1', 'Je tu snad někdo? Haló, ozvěte se.');
    const chg = plan(b0, clone(b0), b1);
    const con = plan(b0, main, b1);
    const kept = (pl: MergePlan, k: string, c: Choice) => [...keptChoices(pl, new Map([[k, c]]))];
    eq('#580: choices kept over a plan made again', [kept(con, 'conflict:d1', 'branch'), kept(con, 'chg:d1', 'reject'), kept(con, 'chg:d1', 'accept'), kept(chg, 'conflict:d1', 'main'), kept(chg, 'conflict:d1', 'both'), kept(chg, 'chg:d1', 'reject')], [
      [['conflict:d1', 'branch']],
      [['conflict:d1', 'main']],
      [],
      [['chg:d1', 'reject']],
      [['chg:d1', 'reject']],
      [['chg:d1', 'reject']],
    ]);
  }
  {
    const fb = clone(b0);
    fb.textMarks = [{ blockId: 'a1', start: 0, end: 4, kind: 'bold' }];
    eq('#580: formatting alone is named (no paragraph changed)', [plan(b0, clone(b0), fb).items, plan(b0, clone(b0), fb).other], [[], ['Formátování a poznámky pod čarou']]);
    eq('#580: …not when that paragraph is decided in the preview', otherChanges(b0, fb, new Set(['a1'])), []);
    set(fb, 'a1', 'Petr jde.');
    eq('#580: …of a changed paragraph it is not', otherChanges(b0, fb), []);
    fb.alts = [{ id: 'x1', b: 'a1', type: 'action', text: 'Jinak.', at: 1, o: 0 }];
    eq('#580: alternates of the branch are named', otherChanges(b0, fb), ['Alternativy odstavců']);
    // A revision mark of an unchanged paragraph: the branch's (merged already), a changed one's the base's.
    const rb = clone(b0);
    set(rb, 'a1', 'Petr jde.');
    rb.revisions.marks = { a1: { set: 1 }, s1: { set: 1 } } as unknown as typeof rb.revisions.marks;
    eq('#580: revision marks of the next base', Object.keys(partBase(b0, rb).revisions.marks), ['s1']);
    const rm = clone(b0);
    rm.revisions.marks = { s2: { set: 1 } } as unknown as typeof rm.revisions.marks;
    eq('#580: …one the branch cleared is gone', Object.keys(partBase(rm, rb).revisions.marks), ['s1']);
    const nb = clone(b0);
    nb.textMarks = [{ blockId: 'a3', start: 0, end: 2, kind: 'bold' }];
    const wholeItem = { parts: { main: [], branch: [B('a3', 'action', 'Prší.')], alts: [] } } as unknown as MergePlan['items'][number];
    eq('#580: the formatting of a paragraph decided whole is offered again', [partBase(b0, nb).textMarks?.length, partBase(b0, nb, [wholeItem]).textMarks?.length ?? 0], [1, 0]);
    // The base after a merge that left the script out: only the script is offered again.
    const next = partBase(b0, fb);
    eq('#580: the script offered again, the other parts not', [kinds(plan(next, clone(b0), fb)), plan(next, clone(b0), fb).other], [['chg:a1'], []]);
  }
  {
    // The branch took an alternate into its script; refused, the main version keeps it as an alternate.
    const b1 = clone(b0);
    b1.alts = [{ id: 'x1', b: 'a1', type: 'action', text: 'Jinak.', at: 1, o: 0 }];
    const sw = clone(b1);
    set(sw, 'a1', 'Jinak.');
    sw.alts = [{ id: 'x2', b: 'a1', type: 'action', text: text(b1, 'a1')!, at: 2, o: 0 }];
    const pa = plan(b1, clone(b1), sw);
    const altIds = (c: Choice) => (pick(pa, { 'chg:a1': c }).alts ?? []).map((x) => x.id).sort();
    eq('#580: an alternate taken into the branch\'s script – accepted, refused', [altIds('accept'), altIds('reject')], [['x2'], ['x1', 'x2']]);
    const gone = clone(b1);
    gone.blocks = gone.blocks.filter((x) => x.id !== 'a1');
    const pg = plan(b1, gone, sw);
    eq('#580: …the paragraph deleted in the main version: its alternate stays', [kinds(pg), pick(pg, { 'conflict:a1': 'main' }).alts?.some((x) => x.id === 'x1')], [['conflict/mainDeleted:a1'], true]);
    // The merge undone (its alternates went back with the script): nothing asked about them, the main text not lost.
    const un = planAgain(b1, clone(b1), sw, 'V', 'undone', false);
    eq('#580: undone – alternates merge with the script, no question', [un.ask, (applyMerge(un.plan, new Map()).alts ?? []).map((x) => x.id)], [[], ['x2']]);
    const sb = clone(sw);
    sb.meta.title = 'Jiný název';
    const un2 = planAgain(b1, clone(b1), sb, 'V', 'undone', false);
    eq('#580: …also when other parts are left out', [un2.ask, (applyMerge(un2.plan, new Map()).alts ?? []).map((x) => x.id), un2.plan.result.meta.title === b1.meta.title], [['Titulní strana a údaje projektu'], ['x2'], true]);
    // The branch's first alternate, the merge undone, the other parts left out: it still comes with the script.
    const fa = clone(b0);
    fa.alts = [{ id: 'x9', b: 'a1', type: 'action', text: 'Nová.', at: 1, o: 0 }];
    fa.meta.title = 'Jiný název';
    eq('#580: undone – the branch\'s first alternate comes', planAgain(b0, { ...clone(b0), alts: [] }, fa, 'V', 'undone', false).plan.result.alts?.map((x) => x.id), ['x9']);
    eq('#580: not written – alternates are asked about too', planAgain(b1, clone(b1), sw, 'V', 'unwritten', false).ask, ['Alternativy odstavců']);
  }
  {
    // The chat stays with its project; every part the preview names is taken over by the app (main.ts can't be loaded here).
    const cb = clone(b0);
    cb.chat = [{ id: 'c1', at: 1, by: 'A', text: 'Ahoj' }] as unknown as Project['chat'];
    const pc = plan(b0, clone(b0), cb);
    eq('#580: a branch\'s chat is not merged and not named', [pc.other, pc.result.chat ?? []], [[], []]);
    const cm = clone(b0);
    cm.chat = [{ id: 'c2', at: 2, by: 'B', text: 'Tady.' }] as unknown as Project['chat'];
    eq('#580: …the main version\'s chat stays as it is', plan(b0, clone(cm), cb).result.chat, cm.chat);
    const src = readFileSync('src/main.ts', 'utf8');
    const from = src.indexOf('function applyFromPanel(');
    const body = src.slice(from, src.indexOf('\nfunction ', from + 10));
    const named = ['meta', 'bible', 'notes', 'noteTags', 'schedule', 'budget', 'shots', 'shotOpts', 'research', 'work', 'stash', 'translations', 'scriptColors', 'pageSize', 'revisions', 'sceneLock', 'season', 'episode', 'alts'];
    eq('#580: the parts taken over from a merge', named.filter((k) => !body.includes(`pr.${k} = p.${k};`)), []);
    eq('#580: …and the Beat Board, the page layout, the locked pages, the pictures', ['applySharedBoard(pr.beatBoard, p.beatBoard)', 'cleanPageLayout(p.pageLayout)', 'cleanPageLock(p.pageLock)', '...p.scriptImages'].filter((k) => !body.includes(k)), []);
  }
  {
    // Split in the main version, deleted in the branch: one choice for both parts.
    const m2 = clone(b0);
    m2.blocks.splice(m2.blocks.findIndex((x) => x.id === 'd1'), 1, B('d1', 'dialogue', 'Je tu někdo?'), B('d9', 'dialogue', 'Haló, ozvěte se.'));
    const b2 = clone(b0);
    b2.blocks = b2.blocks.filter((x) => x.id !== 'd1');
    const ps = plan(b0, m2, b2);
    const all = (c: Choice) => new Map(ps.items.map((x) => [x.key, x.kind === 'conflict' ? c : ('accept' as Choice)]));
    eq('#580: split in main, deleted in the branch – „Hlavní verze“ keeps both parts', applyMerge(ps, all('main')).blocks, m2.blocks);
    eq('#580: …the default too', applyMerge(ps, new Map()).blocks, m2.blocks);
    eq('#580: …„Z větve“ deletes both', ids(applyMerge(ps, all('branch'))).filter((x) => x.startsWith('d')), []);
    // Changed in the main version, split and changed in the branch: refused = the main version's text, once.
    const long0 = clone(b0);
    set(long0, 'a1', 'Petr vejde do pokoje. Petr jde domů.');
    const m3 = clone(long0);
    set(m3, 'a1', 'Petr vejde do pokoje. Petr jde ven.');
    const b3 = clone(long0);
    b3.blocks.splice(1, 1, B('a1', 'action', 'Petr vejde do pokoje.'), B('a9', 'action', 'Petr jde spát.'));
    const pp = plan(long0, m3, b3);
    const refuse = new Map(pp.items.map((x) => [x.key, (x.kind === 'conflict' ? 'main' : 'reject') as Choice]));
    eq('#580: split in the branch with a conflict, all refused – the main version\'s script', applyMerge(pp, refuse).blocks, m3.blocks);
    // #618: the same after „Obojí“ – the alternates of the parts go with „Z větve“.
    const bothParts = applyMerge(pp, new Map());
    const p2 = plan(long0, bothParts, b3);
    const taken = applyMerge(p2, new Map(p2.items.map((x) => [x.key, (x.kind === 'conflict' ? 'branch' : 'accept') as Choice])));
    eq('#618: a paragraph split in the branch – its parts in the script, none left as an alternate', [!!bothParts.alts?.length, text(taken, 'a1'), text(taken, 'a9'), (taken.alts ?? []).map((a) => [a.b, a.text])], [true, 'Petr vejde do pokoje.', 'Petr jde spát.', []]);
    // A table of its own: what each version did with „Anna přijde.“ „Karel odejde.“ (one paragraph or two) × the choice.
    // Whole paragraphs of one version in the script, never a word twice or lost; the branch's changes as alternates.
    const one = (t: string) => [B('v1', 'action', t)];
    const two = (a: string, b: string) => [B('v1', 'action', a), B('v2', 'action', b)];
    const bases: Record<string, Block[]> = { jeden: one('Anna přijde. Karel odejde.'), dva: two('Anna přijde.', 'Karel odejde.') };
    const makes = (w: string): Record<string, Block[]> => ({
      'beze změny, jeden': one('Anna přijde. Karel odejde.'),
      'beze změny, dva': two('Anna přijde.', 'Karel odejde.'),
      'první, jeden': one(`Anna ${w}. Karel odejde.`),
      'první, dva': two(`Anna ${w}.`, 'Karel odejde.'),
      'druhá, jeden': one(`Anna přijde. Karel ${w}.`),
      'druhá, dva': two('Anna přijde.', `Karel ${w}.`),
      'obě, dva': two(`Anna ${w}.`, `Karel ${w}.`),
      smazáno: [],
    });
    const wrap = (l: Block[]) => {
      const p = clone(b0);
      p.blocks = [p.blocks[0], ...clone(l), ...p.blocks.slice(4)];
      return normalizeProject(p);
    };
    const words = (l: Block[]) => l.map((x) => x.text).join(' ').replace(/\s+/g, ' ').trim();
    const wrong: string[] = [];
    let rows = 0;
    for (const [bn, bb] of Object.entries(bases))
      for (const [mn, mb] of Object.entries(makes('zpívá')))
        for (const [vn0, vb] of Object.entries(makes('tančí')))
        for (const deco of ['', 'nový před', 'nový mezi', 'soused na konec', 'celé na konec', 'poznámka pod čarou']) {
          // The first paragraph after the heading is the neighbour before.
          const near = (l: Block[]) => wrap([B('w', 'action', 'Soused.'), ...l]);
          const [pb, pm, pv] = [near(bb), near(mb), near(vb)];
          const vn = `${vn0}${deco ? ` + ${deco}` : ''}`;
          const at = pv.blocks.findIndex((x) => x.id === 'v1');
          if (deco && at < 0) continue;
          if (deco === 'nový před') pv.blocks.splice(at, 0, B('nV', 'action', 'Nový z větve.'));
          if (deco === 'nový mezi') pv.blocks.splice(at + 1, 0, B('nV', 'action', 'Nový z větve.'));
          if (deco === 'soused na konec') pv.blocks.push(...pv.blocks.splice(1, 1));
          if (deco === 'celé na konec') pv.blocks.push(...pv.blocks.splice(at, vb.length));
          if (deco === 'poznámka pod čarou') pv.textMarks = [{ blockId: 'v1', start: 3, end: 4, kind: 'footnote', note: { id: 'fn1', text: 'Pozn.' } }];
          const p = plan(pb, pm, pv);
          for (const how of ['main', 'both', 'branch'] as const) {
            rows++;
            const ch = new Map(p.items.map((x) => [x.key, x.kind === 'conflict' ? how : how === 'main' ? 'reject' : 'accept'] as [string, Choice]));
            const r = applyMerge(p, ch, 1000);
            const mine = r.blocks.filter((x) => /^v/.test(x.id));
            const got = words(mine);
            const all = `${got} ${(r.alts ?? []).map((x) => x.text).join(' ')}`;
            const row = `${bn} × hlavní ${mn} × větev ${vn} × ${how}`;
            const bad = (why: string) => wrong.push(`${row}: ${why} – „${got}“, alternativy ${JSON.stringify((r.alts ?? []).map((x) => x.text))}, položky ${kinds(p).join(' ')}`);
            for (const name of ['Anna', 'Karel']) if (got.split(name).length > 2) bad(`dvakrát ${name}`);
            if (findMarkers(got).length) bad('značka ve scénáři');
            if (how === 'main' && JSON.stringify(r.blocks) !== JSON.stringify(pm.blocks) && p.items.length) bad('odmítnuto, a není to hlavní verze');
            // What the main version wrote stays unless the branch's version was chosen in a conflict.
            const conflict = p.items.some((x) => x.kind === 'conflict');
            if (!(how === 'branch' && conflict) && words(mb).includes('zpívá') && !(how === 'branch' && vb.length === 0) && (got.match(/zpívá/g) ?? []).length !== (words(mb).match(/zpívá/g) ?? []).length) bad('chybí změna hlavní verze');
            // What the branch wrote is in the script, an alternate, or was refused.
            if (how !== 'main' && (all.match(/tančí/g) ?? []).length < (words(vb).match(/tančí/g) ?? []).length) bad('chybí změna větve');
            if (how === 'branch' && p.items[0]?.parts && p.items.length === 1 && vb.length && got !== words(vb)) bad('zvolena větev, a není to její text');
            // Nobody deleted it and it is not there.
            if (mb.length && vb.length) for (const name of ['Anna', 'Karel']) if (!got.includes(name)) bad(`chybí ${name}`);
            if (notMerged(p, ch, r, r).length) bad('falešný poplach');
            const order = r.blocks.map((x) => x.id).join(' ');
            // A whole taken from the branch and nothing new or moved in the main version: the branch's order.
            if (how === 'branch' && p.items.some((x) => x.parts) && mb.length && vb.length && order !== pv.blocks.map((x) => x.id).join(' ')) bad(`pořadí ${order}`);
            // The branch's new paragraph stays before the paragraph it was written before.
            if (deco === 'nový před' && how === 'both' && mb.length && !order.includes('nV v1')) bad(`pořadí ${order}`);
            // A footnote is in the script or with an alternate (else named among the parts merged by themselves).
            if (deco === 'poznámka pod čarou' && how !== 'main' && mb.length && !JSON.stringify([r.textMarks ?? [], r.alts ?? []]).includes('fn1')) bad('chybí poznámka pod čarou');
            // „Only as an alternate“ is said only when there is one.
            for (const x of p.items) if (outcomeOf(x, usedChoices(p, ch).get(x.key)!) === 'alt' && !(r.alts ?? []).length) bad('ohlášená alternativa není');
          }
        }
    eq(`#580: split / joined paragraphs, ${rows} rows`, wrong, []);
    {
      // Joined in the branch, the joined one moved in the main version: never twice.
      const [pb, pm, pv] = [wrap(bases.dva), wrap(bases.dva), wrap(bases.jeden)];
      pm.blocks.push(...pm.blocks.splice(2, 1));
      const p = plan(pb, pm, pv);
      const count = (c: Choice) => words(applyMerge(p, new Map(p.items.map((x) => [x.key, c]))).blocks).split('Karel').length - 1;
      eq('#580: joined in the branch, moved in main – once with every choice', [kinds(p), count('both'), count('main'), count('branch')], [['conflict/both:v1'], 1, 1, 1]);
    }
    {
      // Three paragraphs, joined in one version, moved and changed in the other; every combination of choices:
      // what nobody deleted is in the script exactly once.
      const names = ['Anna', 'Karel', 'Petr'];
      const bad: string[] = [];
      let n = 0;
      for (const type of ['action', 'dialogue'] as const) {
        const src = () => [B('v1', 'action', 'Anna přijde.'), B('v2', type, 'Karel odejde.'), B('v3', 'action', 'Petr mlčí.')];
        const put = (l: Block[], end: Block[] = []) => {
          const p = clone(b0);
          p.blocks = [p.blocks[0], ...clone(l), ...p.blocks.slice(4), ...clone(end)];
          return normalizeProject(p);
        };
        const joinsOf: Record<string, (w: string) => Block[]> = {
          'vše do v1': (w) => [B('v1', 'action', `Anna ${w || 'přijde'}. Karel odejde. Petr mlčí.`)],
          'v2 do v1': (w) => [B('v1', 'action', `Anna ${w || 'přijde'}. Karel odejde.`), src()[2]],
          'v3 do v2': (w) => [src()[0], B('v2', type, `Karel ${w || 'odejde'}. Petr mlčí.`)],
        };
        for (const [jn, make] of Object.entries(joinsOf))
          for (const jw of ['', 'zpívá'])
            for (const moved of [[], ['v1'], ['v2'], ['v3'], ['v2', 'v3']])
              for (const edit of ['', 'v1', 'v2', 'v3'])
                for (const side of ['větev', 'hlavní']) {
                  const other = src().map((x) => (x.id === edit ? { ...x, text: x.text.replace(/ \S+\.$/, ' tančí.') } : x));
                  const o = put(other.filter((x) => !moved.includes(x.id)), other.filter((x) => moved.includes(x.id)));
                  const j = put(make(jw));
                  const p = side === 'větev' ? plan(put(src()), o, j) : plan(put(src()), j, o);
                  let combos: Record<string, Choice>[] = [{}];
                  for (const it of p.items) combos = combos.flatMap((c) => choicesOf(it).map((x) => ({ ...c, [it.key]: x })));
                  for (const c of combos) {
                    n++;
                    const got = words(pick(p, c).blocks);
                    const wrong1 = names.filter((x) => got.split(x).length !== 2);
                    if (wrong1.length) bad.push(`${type} ${jn} ${jw} (${side}), druhá přesun ${moved.join('+')} úprava ${edit}, ${JSON.stringify(c)}: ${wrong1.join(' ')} – „${got}“`);
                  }
                }
      }
      eq(`#580: three paragraphs, ${n} combinations – each once (${bad.length} wrong)`, bad.filter((_, i) => i % Math.ceil(bad.length / 25) === 0), []);
    }
    {
      // Text moved over a paragraph's edge into a new paragraph (another type, elsewhere, joined with the next one,
      // cut and pasted), the other version moved, changed or did the same: each once with every combination of choices.
      const src = () => [B('v1', 'action', 'Anna přijde. Karel odejde.'), B('v3', 'action', 'Petr tady mlčí.')];
      const put = (l: Block[], end: Block[] = []) => {
        const p = clone(b0);
        p.blocks = [p.blocks[0], ...clone(l), ...p.blocks.slice(4), ...clone(end)];
        return normalizeProject(p);
      };
      const makes: Record<string, (n: string) => Project> = {
        'jiný typ': (n) => put([B('v1', 'action', 'Anna přijde.'), B(n, 'dialogue', 'Karel odejde.'), src()[1]]),
        'část na konec': (n) => put([B('v1', 'action', 'Anna přijde.'), src()[1]], [B(n, 'action', 'Karel odejde.')]),
        'do nového s dalším': (n) => put([B('v1', 'action', 'Anna přijde.'), B(n, 'action', 'Karel odejde. Petr tady mlčí.')]),
        'do dalšího': () => put([B('v1', 'action', 'Anna přijde.'), B('v3', 'action', 'Karel odejde. Petr tady mlčí.')]),
        'do dalšího, zbytek upraven': () => put([B('v1', 'action', 'Anna rychle přijde.'), B('v3', 'action', 'Karel odejde. Petr tady mlčí.')]),
        'jiný typ, zbytek upraven': (n) => put([B('v1', 'action', 'Anna rychle přijde.'), B(n, 'dialogue', 'Karel odejde.'), src()[1]]),
        'na konec dalšího, zbytek upraven': () => put([B('v1', 'action', 'Anna rychle přijde.'), B('v3', 'action', 'Petr tady mlčí. Karel odejde.')]),
        'na konec dalšího': () => put([B('v1', 'action', 'Anna přijde.'), B('v3', 'action', 'Petr tady mlčí. Karel odejde.')]),
        'celý do dalšího': () => put([B('v3', 'action', 'Anna přijde. Karel odejde. Petr tady mlčí.')]),
        'vyjmuto a vloženo': (n) => put([src()[0]], [B(n, 'action', 'Petr tady mlčí.')]),
      };
      const others: Record<string, Project> = {};
      for (const moved of [[], ['v1'], ['v3']])
        for (const edit of ['', 'v1', 'v3']) {
          const l = src().map((x) => (x.id === edit ? { ...x, text: x.text.replace(/ \S+\.$/, ' tančí.') } : x));
          others[`přesun ${moved.join('+')} úprava ${edit}`] = put(l.filter((x) => !moved.includes(x.id)), l.filter((x) => moved.includes(x.id)));
        }
      others['úprava začátku v1'] = put([B('v1', 'action', 'Anna pomalu přijde. Karel odejde.'), src()[1]]);
      others['nové slovo v1'] = put([B('v1', 'action', 'Anna přijde brzy. Karel odejde.'), src()[1]]);
      for (const [k, f] of Object.entries(makes)) others[`také ${k}`] = f('nO');
      const bad: string[] = [];
      let n = 0;
      for (const [mn, f] of Object.entries(makes))
        for (const [on, o] of Object.entries(others))
          for (const side of ['větev', 'hlavní']) {
            const [pm, pv] = side === 'větev' ? [o, f('nX')] : [f('nX'), o];
            const p = plan(put(src()), pm, pv);
            let combos: Record<string, Choice>[] = [{}];
            for (const it of p.items) combos = combos.flatMap((c) => choicesOf(it).map((x) => ({ ...c, [it.key]: x })));
            {
              // The same merge again, its base not moved: nothing new.
              const r1 = pick(p, {});
              const p2 = plan(put(src()), r1, pv);
              const r2 = pick(p2, {});
              const alt = (x: Project) => (x.alts ?? []).map((a) => `${a.b}:${a.text}`).sort().join('|');
              if (words(r1.blocks) !== words(r2.blocks) || alt(r1) !== alt(r2) || (!p.items.some((x) => x.kind === 'conflict') && p2.items.length)) bad.push(`${mn} (${side}), druhá ${on}: podruhé ${kinds(p2).join(' ')} – „${words(r1.blocks)}“ → „${words(r2.blocks)}“, ${alt(r1)} → ${alt(r2)}`);
            }
            for (const c of combos) {
              n++;
              const r = pick(p, c);
              const got = words(r.blocks);
              const say = (why: string) => bad.push(`${mn} (${side}), druhá ${on}, ${JSON.stringify(c)}: ${why} – „${got}“`);
              const w1 = ['Anna', 'Karel', 'Petr'].filter((x) => got.split(x).length !== 2);
              if (w1.length) say(w1.join(' '));
              if (Object.values(c).every((x) => x === 'main' || x === 'reject') && ids(r).join(' ') !== ids(pm).join(' ')) say(`pořadí ${ids(r).join(' ')}`);
              // Parts beside each other in the branch stay so.
              const [ob, or] = [ids(pv), ids(r)];
              if (side === 'větev' && p.items.some((x) => x.parts && c[x.key] === 'branch') && ob.includes('nX') && ob[ob.indexOf('nX') - 1] === 'v1' && or[or.indexOf('nX') - 1] !== 'v1') say(`roztrženo ${or.join(' ')}`);
              const one = p.items.length === 1 && p.items[0].parts && c[p.items[0].key] === 'branch';
              if (one && on.startsWith('přesun  ') && side === 'větev' && ids(r).join(' ') !== ids(pv).join(' ')) say(`pořadí ${ids(r).join(' ')}`);
            }
          }
      eq(`#580: text moved into a new paragraph, ${n} combinations (${bad.length} wrong)`, bad.filter((_, i) => i % Math.ceil(bad.length / 25) === 0), []);
    }
    {
      // A name mentioned in the paragraph before is not joined into it: deleted with its line.
      const cu = () => {
        const p = clone(b0);
        p.blocks = [p.blocks[0], B('a1', 'action', 'Dveře se otevřou.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.'), ...p.blocks.slice(4)];
        return normalizeProject(p);
      };
      const [pm, pv] = [cu(), cu()];
      set(pm, 'a1', 'Dveře se zavřou.');
      set(pv, 'a1', 'Dveře se otevřou a vejde PETR.');
      pv.blocks = pv.blocks.filter((x) => x.id !== 'c1' && x.id !== 'd1');
      eq('#580: a name deleted with its line', ids(pick(plan(cu(), pm, pv), {})).slice(0, 3), ['s1', 'a1', 'a2']);
      // The paragraph kept against its deletion stays where it was, not after a neighbour the branch moved away.
      const [km, kv] = [clone(b0), clone(b0)];
      set(km, 'a2', 'Nikdo se neozve.');
      kv.blocks = kv.blocks.filter((x) => x.id !== 'a2');
      kv.blocks.push(...kv.blocks.splice(kv.blocks.findIndex((x) => x.id === 'd1'), 1));
      eq('#580: kept in its place, the neighbour moved away', ids(pick(plan(b0, km, kv), {})), ['s1', 'a1', 'c1', 'a2', 's2', 'a3', 'd1']);
    }
    {
      // New paragraphs that only repeat a name, a heading, a mark or a word are not a part of the changed one.
      const mk = (l: Block[], end: Block[] = []) => {
        const p = clone(b0);
        p.blocks = [p.blocks[0], ...clone(l), ...p.blocks.slice(4), ...clone(end)];
        return normalizeProject(p);
      };
      const cue = (id: string, t: string) => B(id, 'character', t);
      const act = (id: string, t: string) => B(id, 'action', t);
      const hello = B('e1', 'dialogue', 'Ahoj.');
      const scene2 = [B('n1', 'character', 'PETR'), B('m1', 'dialogue', 'Jsem doma.')];
      const alone: [string, Project, Project, Project, string[]][] = [
        ['jméno', mk([cue('k1', 'PETR'), hello]), mk([cue('k1', 'KAREL'), hello], scene2), mk([cue('k1', 'PETR (V.O.)'), hello]), ['n1', 'm1']],
        ['jméno smazané v hlavní', mk([cue('k1', 'PETR'), hello]), mk([]), mk([cue('k1', 'KAREL'), hello], scene2), ['n1', 'm1']],
        ['vykřičník', mk([act('k1', 'Kdo je to?!')]), mk([act('k1', 'Kdo je to?')], [act('n1', 'Stůj!')]), mk([act('k1', 'Kdo je to??')]), ['n1']],
        ['vykřičník vedle', mk([act('k1', 'Kdo je to?!')]), mk([act('k1', 'Kdo je to?'), act('n1', 'Stůj!')]), mk([act('k1', 'Kdo je to??')]), ['n1']],
        ['krátká replika', mk([act('k1', 'Anna přijde. Ne.')]), mk([act('k1', 'Anna přijde.')], [act('n1', 'Ne.')]), mk([act('k1', 'Anna přijde. Nikdy.')]), ['n1']],
        ['slovo', mk([act('k1', 'Ale Petr nejde.')]), mk([act('k1', 'Petr nejde.')], [act('n1', 'Ale co.')]), mk([act('k1', 'Jenže Petr nejde.')]), ['n1']],
        ['obrat', mk([act('k1', 'Po chvíli Petr odejde.')]), mk([]), mk([act('k1', 'Petr odejde.')], [act('n1', 'Po chvíli přijde Karel.')]), ['n1']],
        ['nadpis', mk([B('k1', 'scene', 'INT. KUCHYŇ – DEN'), hello]), mk([B('k1', 'scene', 'INT. KUCHYŇ – NOC'), hello]), mk([hello], [B('n1', 'scene', 'INT. KUCHYŇ – DEN'), act('m1', 'Jiná scéna.')]), ['n1', 'm1']],
      ];
      const lost = alone.flatMap(([name, pb, pm, pv, stay]) => {
        const p = plan(pb, pm, pv);
        return (['both', 'main', 'branch'] as Choice[])
          .filter((c) => {
            const r = applyMerge(p, new Map(p.items.map((x) => [x.key, x.kind === 'conflict' ? c : 'accept'] as [string, Choice])));
            return p.items.some((x) => x.group || x.parts) || stay.some((id) => !ids(r).includes(id));
          })
          .map((c) => `${name} ${c}: ${kinds(p).join(' ')}`);
      });
      eq('#580: a repeated name, heading, mark or word is no part of the changed paragraph', lost, []);
      // The same split in both versions already (merged before): no conflict.
      const one1 = mk([act('v1', 'Anna přijde. Karel odejde.')]);
      const sp = mk([act('v1', 'Anna přijde.'), B('nn', 'dialogue', 'Karel odejde.')]);
      eq('#580: the same split merged before – nothing to decide', kinds(plan(one1, clone(sp), clone(sp))), []);
      // Enter before a text the paragraph has twice, the main version unchanged: no conflict.
      const wait = mk([act('v1', 'Počkej! Kam jdeš? Počkej!')]);
      const cut = mk([act('v1', 'Počkej! Kam jdeš?'), act('nn', 'Počkej!')]);
      eq('#580: a repeated text cut out', [plan(wait, clone(wait), cut), plan(wait, clone(cut), cut)].map((p) => [p.items.filter((x) => x.kind === 'conflict').length, words(p.result.blocks.slice(1, -3))]), [[0, 'Počkej! Kam jdeš? Počkej!'], [0, 'Počkej! Kam jdeš? Počkej!']]);
      // Three sentences, each version cut elsewhere: every one once, nothing to decide twice.
      const tri = (l: string[]) => mk(l.map((x, i) => act(i ? `v1${l.length}${x.length}` : 'v1', x)));
      const pt = plan(tri(['Anna přijde domů. Karel odejde. Petr tady mlčí.']), tri(['Anna přijde domů.', 'Karel odejde. Petr tady mlčí.']), tri(['Anna přijde domů. Karel odejde.', 'Petr tady mlčí.']));
      eq('#580: cut at two places', [pt.items.filter((x) => x.kind === 'conflict').length, words(pt.result.blocks.slice(1, -3))], [0, 'Anna přijde domů. Karel odejde. Petr tady mlčí.']);
      // A whole scene moved by the branch, a paragraph of it kept against its deletion: stays in its scene.
      const w0 = mk([]);
      w0.blocks = [B('s1', 'scene', 'INT. BYT – NOC'), act('a1', 'Petr vejde.'), act('a2', 'Nikdo neodpovídá.'), B('s2', 'scene', 'EXT. ULICE – DEN'), act('b1', 'Prší.'), act('b2', 'Fouká.'), act('b3', 'Mrzne.')];
      const [wm, wv] = [clone(w0), clone(w0)];
      set(wm, 'a2', 'Nikdo se neozve.');
      wv.blocks = [...wv.blocks.slice(3), ...wv.blocks.slice(0, 2)];
      eq('#580: kept in its scene, moved whole', ids(pick(plan(w0, wm, wv), {})), ['s2', 'b1', 'b2', 'b3', 's1', 'a1', 'a2']);
      // A short text cut out right beside its place is a part of the paragraph.
      const ps = plan(mk([act('v1', 'Anna přijde. Ne.')]), mk([act('v1', 'Anna přijde.'), B('nn', 'dialogue', 'Ne.')]), mk([act('v1', 'Anna přijde. Nikdy.')]));
      eq('#580: a short text cut out beside', [kinds(ps), ids(applyMerge(ps, new Map(ps.items.map((x) => [x.key, 'branch' as Choice])))).includes('nn')], [['conflict/both:v1'], false]);
    }
    // The place: where the main version has the paragraph – after its own new one before it.
    {
      const pm = wrap([B('nM', 'action', 'Nový z hlavní.'), ...two('Anna zpívá.', 'Karel odejde.')]);
      const p = plan(wrap(bases.jeden), pm, wrap(one('Anna tančí. Karel odejde.')));
      const r = applyMerge(p, new Map(p.items.map((x) => [x.key, 'branch' as Choice])));
      eq('#580: the branch\'s paragraph at the place of the main version\'s', [kinds(p), ids(r).slice(0, 4), text(r, 'v1')], [['conflict/both:v1'], ['s1', 'nM', 'v1', 'a2'], 'Anna tančí. Karel odejde.']);
    }
  }
  eq('#580: the paragraph gone', missing({}, (p) => void (p.blocks = p.blocks.filter((x) => x.id !== 'd1'))), ['conflict:d1']);
}

// ---- a paragraph split / joined in the branch: its changes decided together (never text twice or lost)
{
  const b0 = base();
  const br = clone(b0);
  const i = br.blocks.findIndex((x) => x.id === 'd1');
  br.blocks.splice(i, 1, B('d1', 'dialogue', 'Je tu někdo?'), B('d9', 'dialogue', 'Haló, ozvěte se.'));
  const pl = plan(b0, clone(b0), br);
  eq('split: two changes, one group', [kinds(pl), pl.items.map((x) => x.group)], [['chg:d1', 'add:d9'], ['g:d1', 'g:d1']]);
  eq('…all accepted: the branch’s', pick(pl, {}).blocks, br.blocks);
  eq('…only the new part rejected: the whole paragraph back, once', pick(pl, { 'add:d9': 'reject' }).blocks, b0.blocks);
  eq('…only the shortened part rejected: the same', pick(pl, { 'chg:d1': 'reject' }).blocks, b0.blocks);
  eq('#580: the choice used is one for the whole group', [...usedChoices(pl, new Map<string, Choice>([['add:d9', 'reject']]))], [['chg:d1', 'reject'], ['add:d9', 'reject']]);

  eq('#580: …also after the plan is made again', [...keptChoices(pl, new Map<string, Choice>([['add:d9', 'reject'], ['chg:d1', 'accept']]))], [['chg:d1', 'reject'], ['add:d9', 'reject']]);

  const bj = clone(b0);
  set(bj, 'd1', 'Je tu někdo? Haló, ozvěte se. Nikdo neodpovídá.');
  bj.blocks[bj.blocks.findIndex((x) => x.id === 'd1')].type = 'dialogue';
  bj.blocks = bj.blocks.filter((x) => x.id !== 'a2');
  const pj = plan(b0, clone(b0), bj);
  const grouped = pj.items.filter((x) => x.group).map((x) => x.key);
  eq('joined: both changes in one group', grouped.sort(), ['chg:d1', 'del:a2']);
  eq('…the deletion alone rejected: both paragraphs back, the text once', pick(pj, { 'del:a2': 'reject' }).blocks, b0.blocks);
  // Unrelated changes are never grouped.
  const bu = clone(b0);
  set(bu, 'a1', 'Petr vtrhne do pokoje.');
  set(bu, 'a3', 'Leje.');
  eq('unrelated changes: no group', plan(b0, clone(b0), bu).items.map((x) => x.group), [undefined, undefined]);
  // The previous paragraph had the deleted text already: no join, decided alone.
  const m2 = clone(b0);
  set(m2, 'd1', 'Je tu někdo? Nikdo neodpovídá.');
  const b2 = clone(m2);
  set(b2, 'd1', 'Je tu vůbec někdo? Nikdo neodpovídá.');
  b2.blocks = b2.blocks.filter((x) => x.id !== 'a2');
  eq('a deletion beside a change containing its text since before: no group', plan(m2, clone(m2), b2).items.map((x) => x.group), [undefined, undefined]);
  // Split in the main version, the branch edited one part: one change, no group of one.
  const m3 = clone(b0);
  m3.blocks.splice(m3.blocks.findIndex((x) => x.id === 'd1'), 1, B('d1', 'dialogue', 'Je tu někdo?'), B('d9', 'dialogue', 'Haló, ozvěte se.'));
  const b3 = clone(b0);
  set(b3, 'd1', 'Je tu někdo? Haló, ozvěte se!');
  const p3 = plan(b0, m3, b3);
  eq('a group has two changes or more', p3.items.every((x) => !x.group || p3.items.filter((y) => y.group === x.group).length > 1), true);
  eq('…here none', p3.items.map((x) => x.group ?? '-'), p3.items.map(() => '-'));
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
