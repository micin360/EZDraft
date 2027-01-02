// What a device does once two people have finished writing at one place (#695, D-248): each user's last text in place
// of its earlier forms in the records, the same records once, nothing of the user lost, the notice once and true.
import { CLASH_MSG, CLASH_OTHER_MSG, CLASH_THEIRS_MSG, keepOverwritten } from '../src/conflicts';
import { allIn, lostIn, writtenOn } from '../src/local/mergetext';
import { newNote } from '../src/research';
import { SamePlace } from '../src/sameplace';
import { cpuMs } from './cputime';
import { newProject, type ConflictPlace, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ------------------------------------------------------------------ a later form of a text
{
  const on = (a: string, b: string) => writtenOn(a, b);
  eq('letters added: a later form', [on('Dům.', 'Dům stojí.'), on('a', 'a'), on('', 'a'), on('Dům a les.', 'Dům u řeky a les stojí.')], ['whole', 'whole', 'whole', 'whole']);
  eq('one word written anew: in part', [on('Dům stoji.', 'Dům stojí.'), on('Dům stojí u řeky.', 'Dům stál u řeky dlouho.')], ['word', 'word']);
  eq('more taken away: no later form', [on('Dům stojí u řeky.', 'Les roste za horou.'), on('Dům stojí u řeky.', 'Dům.')], [null, null]);
}

// ------------------------------------------------------------------ the records put right
const PLACE: ConflictPlace = { col: 'rnote', item: 'n1', field: 'text' };
const BASE = 'Kavárna. Konec.';
const text = (mid: string) => `Kavárna${mid}. Konec.`;
const setup = (value = BASE) => {
  const p: Project = newProject([]);
  p.research = { notes: [{ ...newNote({ text: value }), id: 'n1' }], refs: [], cites: [] } as never;
  const t = { now: 0, jobs: [] as { at: number; f: () => void }[], said: [] as string[], changes: 0 };
  const s = new SamePlace({
    project: () => p,
    changed: () => void t.changes++,
    say: (x) => void t.said.push(x),
    now: () => t.now,
    later: (f, ms) => {
      const j = { at: t.now + ms, f };
      t.jobs.push(j);
      return () => void (t.jobs = t.jobs.filter((x) => x !== j));
    },
  });
  const note = () => p.research!.notes[0];
  return {
    p,
    s,
    t,
    /** The user types: the place has `v`. */
    type(v: string) {
      const was = note().text;
      note().text = v;
      s.typed(PLACE, v, was);
      t.now += 200;
    },
    /** A collaborator's edit is shown: the text and the records of the shared document. */
    remote(v: string, ...recs: [string, string][]) {
      s.before();
      note().text = v;
      for (const [k, o] of recs) keepOverwritten(p, PLACE, k, o);
      s.look();
      t.now += 100;
    },
    rest(ms = 10_000) {
      const end = t.now + ms;
      for (let j; (j = t.jobs.sort((a, b) => a.at - b.at)[0]) && j.at <= end; ) {
        t.jobs.shift();
        t.now = Math.max(t.now, j.at);
        j.f();
      }
      t.now = end;
    },
    open: () => (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.kept, c.other]),
  };
};
{
  const x = setup();
  x.type(text(' a'));
  x.type(text(' a za'));
  x.remote(text(' a za'), [text(' a'), text(' i')], [text(' i'), text(' a za')]);
  x.type(text(' a za barem'));
  eq('nothing is done or said while the user writes', [x.t.said, x.open().length], [[], 2]);
  x.rest();
  eq('the user\'s earlier forms are the last one now; the two records are one', x.open(), [[text(' a za barem'), text(' i')]]);
  eq('… said once: the user\'s is there', x.t.said, [CLASH_MSG]);
  x.remote(text(' a za barem'), [text(' a za barem'), text(' i okno')]);
  x.rest();
  eq('… the collaborator\'s whole text beside a part of it: the part goes, nothing said again', [x.open(), x.t.said.length], [[[text(' a za barem'), text(' i okno')]], 1]);
}
for (const first of [0, 1]) {
  // A record put right becomes one that is there already: that one stays.
  const x = setup();
  x.type(text(' a'));
  x.type(text(' a za'));
  const recs: [string, string][] = [[text(' a za'), text(' i okno')], [text(' i okno'), text(' a')]];
  x.remote(text(' a za'), ...recs);
  x.p.mergeConflicts!.sort((c, d) => (Number(d.other === text(' a')) - Number(c.other === text(' a'))) * (first ? 1 : -1));
  x.rest();
  eq(`two records of one writing (${first ? 'the half one first' : 'the whole one first'}): one stays`, x.open(), [[text(' a za'), text(' i okno')]]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' i okno'), [text(' i okno'), text(' a za')]);
  x.rest();
  eq('the collaborator\'s text took the place: the user\'s whole one is in the record', x.open(), [[text(' i okno'), text(' a za barem')]]);
  eq('… and it is said so', x.t.said, [CLASH_THEIRS_MSG]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' i okno'), [text(' a za barem'), text(' i okno')]);
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }) as never);
  x.s.look();
  x.rest();
  eq('the last record with the user\'s text withdrawn elsewhere: told again', x.open(), [[text(' i okno'), text(' a za barem')]]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' i okno'), [text(' i okno'), text(' a za barem')]);
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ ...c, state: 'resolved' as const }));
  x.s.look();
  x.rest();
  eq('decided meanwhile: nothing added, nothing said', [x.open(), x.t.said], [[], []]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' a za barem i okno'), [text(' a za'), text(' i')]);
  x.rest();
  eq('all of both is in the text: no record, nothing said', [x.open(), x.t.said], [[], []]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' a za barem'), [text(' a za barem'), text(' i okno')], [text(' a za barem'), text(' i okno ')]);
  x.rest();
  eq('two records that differ in a space only: one stays', [x.open().length, x.open()[0]?.[1]?.includes(' i okno')], [1, true]);
}
{
  // The collaborator took a sentence out: never „a part of what is there“.
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' a za barem'), [text(' a za barem'), 'Kavárna.']);
  x.rest();
  eq('a text with something taken out stays in its record', x.open(), [[text(' a za barem'), 'Kavárna.']]);
}
{
  const x = setup();
  x.type(text(' a'));
  x.remote(text(' i'), [text(' i'), text(' a')]);
  x.type(text(' i b'));
  x.remote(text(' a'), [text(' a'), text(' i b')]);
  x.rest();
  eq('both versions are the user\'s: said so', [x.open(), x.t.said], [[[text(' a'), text(' i b')]], [CLASH_OTHER_MSG]]);
}
{
  const x = setup();
  keepOverwritten(x.p, PLACE, BASE, 'Kavárna.');
  x.s.look(PLACE);
  eq('a field saved when it is left: said at once', x.t.said, [CLASH_MSG]);
  // The same two values once more, the record still open (#695): no other record, said again.
  eq('the same two values once more: no other record', [keepOverwritten(x.p, PLACE, BASE, 'Kavárna.'), x.open().length], [false, 1]);
  x.s.again(PLACE);
  eq('… not twice for one save', x.t.said.length, 1);
  x.t.now += 6_000;
  x.s.again(PLACE);
  eq('… said again, at once', [x.t.said, x.open().length], [[CLASH_MSG, CLASH_MSG], 1]);
  x.s.reset();
  x.rest(100_000);
  eq('… another project: nothing more', [x.t.said.length, x.t.jobs.length], [2, 0]);
}

{
  // The collaborator's value is the very one the user had on the way: both stay, whichever is there.
  const rate: ConflictPlace = { col: 'budget', item: 'r1', field: 'rate' };
  for (const there of ['15', '157']) {
    const x = setup();
    const v = { now: '1' };
    const s = new SamePlace({ project: () => x.p, value: () => v.now, changed: () => {}, say: (m) => void x.t.said.push(m), now: () => x.t.now, later: (f, ms) => {
      const j = { at: x.t.now + ms, f };
      x.t.jobs.push(j);
      return () => void (x.t.jobs = x.t.jobs.filter((y) => y !== j));
    } });
    for (const d of ['15', '157']) {
      s.typed(rate, d, v.now);
      v.now = d;
    }
    s.before();
    v.now = there;
    keepOverwritten(x.p, rate, there, there === '15' ? '157' : '15');
    s.look();
    x.rest();
    eq(`15 by the collaborator, 157 by the user, ${there} there: both stay`, [x.open(), x.t.said], [[there === '15' ? ['15', '157'] : ['157', '15']], [CLASH_OTHER_MSG]]);
  }
}
{
  // An earlier form of the user's text is what is there now (put there by another device): its record says so.
  const x = setup();
  x.type(text(' a'));
  x.type(text(' a za barem'));
  x.remote(text(' a'), [text(' a'), text(' i okno')]);
  x.rest();
  eq('an earlier form of the user\'s is there: the record shows what is there, the last one is told too', [x.open().some(([k, o]) => k === text(' a') && o === text(' i okno')), x.open().some((c) => c.includes(text(' a za barem')))], [true, true]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' a za barem'), [text(' a za barem'), text(' i okno')]);
  x.rest();
  x.remote(text(' a za pultem'));
  x.rest();
  eq('an ordinary edit after it is over: nothing said', x.t.said, [CLASH_MSG]);
  x.t.now += 100_000;
  x.remote(text(' u pultu'));
  x.rest();
  eq('… nor later', x.t.said, [CLASH_MSG]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' a za barem'), [text(' a za barem'), text(' i okno')]);
  x.p.research!.notes[0].text = BASE; // a step back
  x.rest();
  eq('taken back by the user: theirs is not said to be there', x.t.said, [CLASH_MSG]);
}
{
  const x = setup();
  x.type(text(' a za'));
  x.remote(text(' a za'), [text(' a'), text(' i')], [text(' a za'), text(' i')]);
  x.s.decided({ ...PLACE, item: 'n2' });
  eq('a record of another place decided: this one goes on', x.t.jobs.length, 1);
  x.s.decided(PLACE);
  x.rest();
  eq('… of this place: nothing more', [x.t.jobs.length, x.t.said], [0, []]);
}

// ------------------------------------------------------------------ what is written after a writing that is over (#782)
const after = () => {
  const x = setup();
  x.type(text(' a za '));
  x.type(text(' a za barem'));
  x.remote(text(' a za barem'), [text(' a za barem'), text(' i okno')]);
  eq('a record of the writing going on: not over', x.p.mergeConflicts!.map((c) => x.s.isOver(c.id)), [false]);
  x.rest(3_000);
  eq('… put right and told: over', [x.p.mergeConflicts!.map((c) => x.s.isOver(c.id)), x.s.isOver('mc-none')], [[true], false]);
  return x;
};
const FIRST = [text(' a za barem'), text(' i okno')];
{
  const x = after();
  // (The whole text taken out and written again, the collaborator's words elsewhere come meanwhile.)
  x.type('');
  x.type('Kav');
  x.type(BASE);
  x.remote(`Velká ${BASE}`);
  x.type(`Velká ${BASE} P`);
  x.type(`Velká ${BASE} `);
  x.remote(`Velká stará ${BASE} `);
  x.type(`Velká stará ${BASE} Tma.`);
  x.rest();
  eq('written on after it is over: the record stays as it was, no other one, nothing said', [x.open(), x.t.said], [[FIRST], [CLASH_MSG]]);
}
{
  const x = after();
  x.remote(`${text(' a za barem')} Tma.`);
  x.rest();
  eq('the collaborator writes elsewhere right after it: nothing said, the record as it was', [x.open(), x.t.said], [[FIRST], [CLASH_MSG]]);
}
{
  const x = after();
  x.remote(text(' i okno'));
  x.rest();
  eq('the collaborator\'s version gets there right after it all the same: said so', [x.open().length, x.t.said], [1, [CLASH_MSG, CLASH_THEIRS_MSG]]);
}
// A message that comes later than that: what it says of the first writing is put right and told all the same.
{
  const x = after();
  x.rest(6_000);
  x.remote(text(' i okna'), [text(' i okna'), text(' a za ')]);
  x.rest();
  eq('a late version and a record of a text half written: the user\'s last text in it, said whose version is there', [x.open().sort(), x.t.said], [[FIRST, [text(' i okna'), text(' a za barem')]].sort(), [CLASH_MSG, CLASH_THEIRS_MSG]]);
}
{
  const x = after();
  x.rest(6_000);
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }) as never);
  x.remote(text(' i okna'), [text(' i okna'), text(' u baru')]);
  x.rest();
  eq('a late version, the user\'s text neither in the place nor in a record: told', x.open().some((c) => c.includes(text(' a za barem'))), true);
}
{
  const x = after();
  x.rest(6_000);
  x.remote(`${text(' a za barem')} Tma.`, [`${text(' a za barem')} Tma.`, text(' a za ')]);
  x.rest();
  eq('a late record of a text that is all in the place: taken out, the first one as it was', x.open(), [FIRST]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' i'), [text(' i'), text(' a za barem')]);
  x.rest(6_000);
  // (The collaborator's device put its record right, and they write elsewhere already: all of it comes at once.)
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }) as never);
  x.remote(`${text(' i okno')} Tma.`, [text(' i okno'), text(' a za barem')]);
  x.rest();
  eq('the record put right by the other one comes with what they write next: left as it is, nothing more said', [x.open(), x.t.said], [[[text(' i okno'), text(' a za barem')]], [CLASH_THEIRS_MSG]]);
}
{
  const x = after();
  x.remote(text(' i okno'));
  x.type(`${text(' i okno')} T`);
  x.rest();
  eq('the collaborator\'s version gets there and the user writes on at once: said all the same, the record as it was', [x.open(), x.t.said], [[FIRST], [CLASH_MSG, CLASH_THEIRS_MSG]]);
}
{
  const x = after();
  x.remote(`${text(' a za barem')} Tma.`);
  x.rest(6_000);
  x.remote(`${text(' i okno')} Tma.`, [`${text(' i okno')} Tma.`, `${text(' u baru')} Tma.`]);
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => (c.other === text(' i okno') ? ({ id: c.id, state: 'gone' } as never) : c));
  x.s.look();
  x.rest();
  eq('written elsewhere by the other one, then a late version and the record of the user\'s text gone: told again', x.open().some((c) => c.includes(text(' a za barem'))), true);
}
{
  const x = after();
  x.rest(6_000);
  x.remote(text(' i okna'));
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }) as never);
  x.s.look();
  x.rest();
  eq('the text pushed out of the place first, its record gone only after that: told again', x.open(), [[text(' i okna'), text(' a za barem')]]);
}
// The very same two texts in two records: every window takes out the same one, whatever order it has them in.
for (const turned of [false, true]) {
  const x = setup();
  x.type(text(' a za barem'));
  x.s.before();
  const two = [
    { id: 'x-aaa', state: 'open', kind: 'value', place: PLACE, kept: text(' a za barem'), other: text(' i okno'), at: '2026-01-05T08:00:00Z' },
    { id: 'x-bbb', state: 'open', kind: 'value', place: PLACE, kept: text(' i okno'), other: text(' a za barem'), at: '2026-01-05T08:00:00Z' },
  ];
  x.p.mergeConflicts = (turned ? two.reverse() : two) as Project['mergeConflicts'];
  x.s.look();
  x.rest();
  eq(`the same two texts in two records${turned ? ', the other way round' : ''}: the first one by its id stays`, x.p.mergeConflicts!.filter((c) => c.state === 'open').map((c) => c.id), ['x-aaa']);
}
// Changed otherwise than by typing (a step back) once it is over: another writing as well.
for (const wait of [0, 6_000]) {
  const x = after();
  x.rest(wait);
  x.p.research!.notes[0].text = BASE;
  x.remote(BASE, [BASE, text(' i okno na dvůr')]);
  x.rest();
  eq(`a step back ${wait ? 'a while ' : ''}after it, then another record: the first one as it was`, x.open().sort(), [FIRST, [BASE, text(' i okno na dvůr')]].sort());
}
{
  const x = after();
  x.type(`${text(' a za barem')} T`);
  x.type(`${text(' a za barem')} Tma.`);
  x.remote(`${text(' a za barem')} Tma.`, [`${text(' a za barem')} T`, `${text(' a za barem')} Ticho.`]);
  x.rest();
  eq('another conflict elsewhere: a record of its own, the first one as it was', x.open().sort(), [FIRST, [`${text(' a za barem')} Tma.`, `${text(' a za barem')} Ticho.`]].sort());
}
{
  const x = after();
  x.type(text(' a za barem spí'));
  x.remote(text(' a za barem spí'), [text(' a za barem spí'), text(' i okno na dvůr')]);
  x.rest();
  eq('both go on at the same place: one record with all of it', x.open(), [[text(' a za barem spí'), text(' i okno na dvůr')]]);
}
{
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' i okno'), [text(' i okno'), text(' a za barem')]);
  x.rest(3_000);
  x.type('Tma.');
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }) as never);
  x.s.look();
  x.rest();
  eq('the text was in the record only: taken out elsewhere it is told again', x.open(), [['Tma.', text(' a za barem')]]);
}
{
  const x = after();
  x.type(text(' a'));
  x.remote(text(' a'), [text(' a'), text(' u okna')]);
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => (c.other === text(' i okno') ? { ...c, state: 'resolved' as const } : c));
  x.s.look();
  x.rest();
  eq('the first record decided: nothing at the place is put right after that, nothing said', [x.open(), x.t.said], [[[text(' a'), text(' u okna')]], [CLASH_MSG]]);
}

/// ------------------------------------------------------------------ the end of a word is the collaborator's (#800)
for (const [base, own, there, rec] of [
  ['Vchází', 'Vchází žena', 'Vchází žen a Jana', 'Vchází žen'],
  ['Petra', 'Petra běžela', 'Petra běž a křičela', 'Petra běžel'],
  ['Vchází', 'Vchází žena', 'Vchází žen a muž', 'Vchází žen'],
  ['Stojí u řeky.', 'Stojí u řeky. b41iy', 'Stojí u řeky. b4 c51iy', 'Stojí u řeky. b41i'],
  ['Vchází', 'Vchází žena', 'Dnes Vchází žen a Jana', 'Vchází žen'],
  ['Vchází', 'Vchází žena', 'Vchází žen, Jana', 'Vchází žen'],
  ['Zní', 'Zní ozvěna', 'Zní ozvěnhrana', 'Zní ozvěn'],
  ['Cena', 'Cena 100', 'Cena 1500', 'Cena 10'],
  ['Sraz v', 'Sraz v 12:30', 'Sraz v 12 a 15:30', 'Sraz v 12'],
]) {
  const x = setup(base);
  x.type(rec);
  x.type(own);
  x.remote(there, [there, rec]);
  x.rest();
  eq(`„${own}“, „${there}“ in the place: the whole word is in the record`, x.open(), [[there, own]]);
}
{
  const x = setup('Vchází');
  x.type('Vchází žen');
  x.type('Vchází žena');
  x.remote('Vchází žen a Jana', ['Vchází žen a Jana', 'Vchází žen']);
  x.type('Dnes Vchází žen a Jana');
  x.rest();
  eq('… also when the user writes on after it', x.open().some((c) => c.includes('Vchází žena')), true);
}
{
  const x = setup('Vchází');
  x.type('Vchází žena');
  x.remote('Vchází žen a žena', ['Vchází žen a žena', 'Vchází žen']);
  x.rest();
  eq('the whole word is there after all: no record', [x.open(), x.t.said], [[], []]);
}
{
  const x = setup('Vázne');
  x.type('Vázne spolupráce');
  x.type('Vázne spolu práce');
  x.remote('Vázne spolu práce');
  x.rest();
  eq('the user parts their own word: no record, nothing said', [x.open(), x.t.said], [[], []]);
  x.type('Vázne spolu práce všude');
  x.remote('Vázne spolu práce všude', ['Vázne spolupráce', 'Vázne stroj']);
  x.rest();
  eq('… with a record: the parted one is the last text, no other record', x.open(), [['Vázne spolu práce všude', 'Vázne stroj']]);
}

// A record taken out here, all of it being in the place, while the other one writes on from their text not knowing it.
const takenOut = () => {
  const x = setup('Rybář stojí. Vchází');
  x.type('Rybář stojí. Vchází žena');
  x.remote('Rybář stojí. Vchází žena', ['Rybář stojí. Vchází žena', 'Rybář stojí. Vchází žen ']);
  x.rest();
  eq('the other one has a part of the word only: no record', x.open(), []);
  return x;
};
{
  const x = takenOut();
  x.rest(300_000); // (without a connection)
  x.remote('Rybář stojí. Vchází žen a');
  x.remote('Rybář stojí. Vchází žen a Jana');
  x.rest();
  eq('… they wrote on after it: the user\'s text is told, once', x.open(), [['Rybář stojí. Vchází žen a Jana', 'Rybář stojí. Vchází žena']]);
}
{
  const x = takenOut();
  x.remote('Rybář sedí. Vchází žena');
  x.rest(100_000);
  x.remote('Rybář sedí. Vchází muž');
  x.rest();
  eq('… they changed another word, and the user\'s one long after: ordinary edits', [x.open(), x.t.said], [[], []]);
}
{
  const x = takenOut();
  x.type('Rybář stojí. Vchází žena stará');
  x.rest(100_000);
  x.remote('Rybář stojí. Vchází žen a Jana');
  x.rest();
  eq('… the user wrote on: their last text is told', x.open(), [['Rybář stojí. Vchází žen a Jana', 'Rybář stojí. Vchází žena stará']]);
}
{
  const x = takenOut();
  x.p.mergeConflicts = [...x.p.mergeConflicts!, { id: 'x-res', state: 'resolved', kind: 'value', place: PLACE, kept: 'Rybář stojí. Vchází žena', other: 'Rybář stojí. Vchází muž', at: '2026-01-05T08:00:00Z' }];
  x.remote('Rybář stojí. Vchází muž');
  x.rest();
  eq('… somebody decided about that text: not told again', [x.open(), x.t.said], [[], []]);
}
{
  const x = takenOut();
  x.type('Rybář stojí. Vchází ženy');
  x.rest(100_000);
  x.remote('Rybář stojí. Vchází žen a Jana');
  x.rest();
  eq('… the user changed the word: the last one is told', x.open(), [['Rybář stojí. Vchází žen a Jana', 'Rybář stojí. Vchází ženy']]);
}
{
  const x = takenOut();
  x.remote('Rybář stojí. Vchází žen a Jana');
  x.t.now += 61_000; // (the window was asleep)
  x.remote('Rybář stojí. Vchází žen a Jana.');
  x.rest();
  eq('… a window asleep before it was told: told all the same', x.open().some((c) => c.includes('Rybář stojí. Vchází žena')), true);
}
{
  // All of both was there: the other one corrects their own word later.
  const x = setup();
  x.type(text(' a za barem'));
  x.remote(text(' a za barem i okno'), [text(' a za barem'), text(' i okno')]);
  x.rest();
  x.remote(text(' a za barem i okna'));
  x.rest();
  eq('the other one corrects their own word after the record was taken out: nothing', [x.open(), x.t.said], [[], []]);
}
{
  // … or what they put elsewhere while the user wrote.
  const x = setup('Vchází');
  x.type('Vchází že');
  x.remote('Venku pršy. Vchází že');
  x.type('Venku pršy. Vchází žena');
  x.remote('Venku pršy. Vchází žena', ['Venku pršy. Vchází že', 'Venku pršy. Vchází ž ']);
  x.rest();
  eq('… taken out', x.open(), []);
  x.remote('Venku prší. Vchází žena');
  x.rest();
  eq('the other one corrects a word elsewhere: nothing', [x.open(), x.t.said], [[], []]);
}
{
  // … or right beside the user's words, who writes on after it.
  const x = setup('Vchází');
  x.type('Vchází že');
  x.type('Vchází žena');
  x.remote('Vchází žena a Jana', ['Vchází že', 'Vchází a Jana']);
  x.type('Vchází žena a Jana.');
  x.rest();
  eq('… right beside it: taken out', x.open(), []);
  x.remote('Vchází žena a Jany.');
  x.rest();
  eq('… the other one corrects that word: nothing', [x.open(), x.t.said], [[], []]);
}
for (const [name, seen, other, end, now] of [
  ['before them', ['Vchází Jana že'], 'Vchází Jana', 'Vchází Jana žena', 'Vchází Jany žena'],
  ['after them, letter by letter', ['Vchází že m', 'Vchází že mu', 'Vchází že muz'], 'Vchází muz', 'Vchází žena muz', 'Vchází žena muž'],
] as const) {
  const x = setup('Vchází');
  x.type('Vchází že');
  for (const v of seen) x.remote(v);
  x.type(end);
  x.remote(end, ['Vchází žena', other]);
  x.rest();
  eq(`… beside the user's words, ${name}: taken out`, x.open(), []);
  x.remote(now);
  x.rest();
  eq(`… beside the user's words, ${name}, corrected: nothing`, [x.open(), x.t.said], [[], []]);
}
{
  // The text comes back whole where a collaborator put a word into it; then they take a part of it out.
  const x = setup('Vchází');
  x.type('Vchází stará');
  x.type('Vchází stará žena');
  x.remote('Vchází stará moc žena', ['Vchází stará', 'Vchází stará moc']);
  x.rest();
  eq('a word put among the user\'s: taken out', x.open(), []);
  x.remote('Vchází stará moc tiše');
  x.rest();
  eq('… one of the user\'s gone after that: told', x.open().some((c) => c.some((t) => t?.includes('stará žena'))), true);
}
{
  const x = setup('Vchází');
  x.type('Vchází že');
  x.type('Vchází žena');
  x.remote('Vchází Jana', ['Vchází Jana', 'Vchází že']);
  x.remote('Vchází žena Jana');
  x.rest();
  eq('the user\'s word gone and back: taken out', x.open(), []);
  x.remote('Vchází Jana sama');
  x.rest();
  eq('… gone again: told', x.open().some((c) => c.some((t) => t?.includes('žena'))), true);
}
{
  const x = setup('Vchází');
  x.type('Vchází že');
  x.type('Vchází žena');
  x.remote('Vchází žena Jsna');
  x.remote('Vchází žena J');
  x.remote('Vchází žena Jana', ['Vchází že', 'Vchází Jana']);
  x.type('Vchází žena Jana.');
  x.rest();
  x.remote('Vchází žena Jany.');
  x.rest();
  eq('a collaborator takes letters of their own back beside the user\'s word: nothing', [x.open(), x.t.said], [[], []]);
}
for (const [name, put, other, now] of [
  ['a comma and a word', 'Vchází žena, Jana sem', 'Vchází Jana sem', 'Vchází žena, Jana tam'],
  ['a word before it that begins alike', 'Vchází žen a žena sem', 'Vchází žen a sem', 'Vchází žen a žena tam'],
] as const) {
  const x = setup('Vchází sem');
  x.type('Vchází že sem');
  x.type('Vchází žena sem');
  x.remote(put, ['Vchází že sem', other]);
  x.rest();
  x.remote(now);
  x.rest();
  eq(`${name} beside the user's in the middle, then another word changed: nothing`, [x.open(), x.t.said], [[], []]);
}
{
  // The user's words come back one after the other, an earlier text of theirs beside a later one.
  const x = setup('Vchází');
  x.type('Vchází stará');
  x.type('Vchází stará žena');
  x.remote('Vchází Jana', ['Vchází Jana', 'Vchází stará']);
  x.remote('Vchází stará Jana');
  x.remote('Vchází stará žena Jana');
  x.rest();
  eq('the user\'s words back one by one: taken out', x.open(), []);
  x.remote('Vchází žena Jana');
  x.rest();
  eq('… one of them gone: told', x.open().some((c) => c.some((t) => t?.includes('stará žena'))), true);
}
{
  const x = setup('Vchází');
  x.type('Vchází že');
  x.type('Vchází žena');
  x.remote('Vchází Jana', ['Vchází Jana', 'Vchází že']);
  x.type('Vchází Jana stojí');
  x.remote('Vchází žena Jana stojí');
  x.rest();
  eq('the earlier of two texts of the user back: taken out', x.open(), []);
  x.remote('Vchází Jana stojí');
  x.rest();
  eq('… gone again: told', x.open().some((c) => c.some((t) => t?.includes('žena'))), true);
}
{
  const x = setup('Jana');
  x.type('Jana žen');
  x.type('Jana žena');
  x.remote('Jana žen');
  x.remote('Jana žena', ['Jana žena', 'Jana žen']);
  x.rest();
  x.remote('Hana žena');
  x.rest();
  eq('a word before the user\'s that ends alike, changed: nothing', [x.open(), x.t.said], [[], []]);
}
{
  const x = setup('Vchází');
  x.type('Vchází že');
  x.type('Vchází žena');
  x.remote('Vchází Jana', ['Vchází Jana', 'Vchází že']);
  x.remote('Vchází žena Jana sem');
  x.type('Vchází žena Jana sem.');
  x.rest();
  x.remote('Vchází žena Jana tam.');
  x.rest();
  eq('a collaborator changes a word that came with the user\'s: nothing', [x.open(), x.t.said], [[], []]);
}
{
  const x = setup('Stojí. Vchází');
  x.type('Stojí. Vchází žena');
  x.remote('Dnes Stojí. Vchází žena', ['Stojí. Vchází žena', 'Dnes Stojí. Vchází žen ']);
  x.rest();
  eq('a collaborator\'s word elsewhere: taken out', x.open(), []);
  x.type('Dnes Stojí. Vchází ženy');
  x.remote('Dnes Stojí. Vchází žen a Jana');
  x.rest();
  eq('… the user corrected theirs, then it is gone: told', x.open().some((c) => c.some((t) => t?.includes('ženy'))), true);
}
{
  const x = setup('Rybář stojí. Vchází');
  x.type('Rybář stojí tu. Vchází');
  x.remote('Rybář stojí tu. Vchází žena');
  x.type('Rybář stojí tu. Vchází žena.');
  x.remote('Rybář stojí tu. Vchází žena.', ['Rybář stojí. Vchází žena', 'Rybář stojí. Vchází žen ']);
  x.rest();
  eq('a record of two others where the user wrote too: taken out', x.open(), []);
  x.remote('Rybář stojí tu. Vchází žen a Jana.');
  x.rest();
  eq('… the word of one of them gone: told', x.open().some((c) => c.some((t) => t?.includes('žena'))), true);
}
{
  const x = setup('Vchází Jana');
  for (const v of ['žJana', 'žeJana', 'ženJana', 'ženaJana', 'žena Jana']) x.type(`Vchází ${v}`);
  x.remote('Vchází žena Jana sem', ['Vchází žena Jana', 'Vchází Jana sem']);
  x.rest();
  eq('written right before somebody\'s word: taken out', x.open(), []);
  x.remote('Vchází žena Jany sem');
  x.rest();
  eq('… that word is not the user\'s: nothing', [x.open(), x.t.said], [[], []]);
}
{
  const x = setup('Vchází');
  x.type('Vchází že');
  x.type('Vchází žena');
  x.remote('Vchází žena Jana', ['Vchází že', 'Vchází Jana']);
  x.type('Vchází žena Jana.');
  x.rest();
  x.remote('Vchází žena Jana, sestra');
  x.rest();
  eq('a full stop of the user\'s written over: nothing', [x.open(), x.t.said], [[], []]);
}
{
  // A word that was there before, only written on by the user, makes nobody's text theirs.
  const x = setup('Stojí Jan. Vchází');
  x.type('Stojí Jana. Vchází');
  x.remote('Stojí Jana. Vchází žena');
  x.type('Stojí Jana. Vchází žena sama');
  x.remote('Stojí Jana. Vchází žena sama', ['Stojí Jan. Vchází žena', 'Stojí Jan. Vchází žen ']);
  x.rest();
  eq('a record of two others, the user corrected a word elsewhere: taken out', x.open(), []);
  x.remote('Stojí Jana. Vchází žen a Petr sama');
  x.rest();
  eq('… the word of one of them gone: told', x.open().some((c) => c.some((t) => t?.includes('žena'))), true);
}
{
  // A letter put into a word: the whole word is the user's.
  const x = setup('Vchází');
  x.type('Vchází žna');
  x.type('Vchází žena');
  x.remote('Vchází žena', ['Vchází žena', 'Vchází žen ']);
  x.rest();
  x.remote('Vchází žen a Jana');
  x.rest();
  eq('a word of the user corrected inside, then gone: told', x.open().some((c) => c.some((t) => t?.includes('žena'))), true);
}
{
  // Writing in a long text costs nothing that grows with it.
  const long = Array.from({ length: 2000 }, (_, i) => `slovo${i}`).join(' ');
  const x = setup(`${long} ${long.slice(0, 20)}`);
  let v = x.p.research!.notes[0].text;
  const t0 = cpuMs();
  for (let i = 0; i < 300; i++) x.type((v += i % 6 ? 'a' : ' '));
  const ms = (cpuMs() - t0) / 300;
  console.log(`TIME a letter in a text of 2000 words: ${ms.toFixed(3)} ms`);
  eq('a letter in a text of 2000 words: well under 2 ms', ms < 2 || ms, true);
}
{
  // … after a step back.
  const x = after();
  const was = x.p.research!.notes[0].text;
  x.p.research!.notes[0].text = `${was} Teď`;
  x.remote(`Venku pršy. ${was} Teď`);
  x.type(`Venku pršy. ${was} Teď že`);
  x.type(`Venku pršy. ${was} Teď žena`);
  x.remote(`Venku pršy. ${was} Teď žena`, [`Venku pršy. ${was} Teď že`, `Venku pršy. ${was} Teď ž `]);
  x.rest();
  const said = x.t.said.length;
  x.remote(`Venku prší. ${was} Teď žena`);
  x.rest();
  eq('… after a change by a button: nothing', [x.open(), x.t.said.length], [[FIRST], said]);
}
for (const wait of [0, 200_000]) {
  // Of two others, taken out by this device, which writes elsewhere.
  const x = setup('Rybář stojí. Vchází');
  x.type('Rybář stojí tu. Vchází');
  x.remote('Rybář stojí tu. Vchází žena', ['Rybář stojí. Vchází žena', 'Rybář stojí. Vchází žen ']);
  x.rest();
  eq('a record of two others, all of it in the place: taken out', [x.open(), x.t.said], [[], []]);
  x.rest(wait);
  x.remote('Rybář stojí tu. Vchází žen a Jana');
  x.rest();
  eq('… the one\'s word is gone from it later: told, no word to this user', [x.open(), x.t.said], [[['Rybář stojí tu. Vchází žen a Jana', 'Rybář stojí. Vchází žena']], []]);
}
{
  // Taken out elsewhere: this user's word is remembered here too.
  const x = setup('Rybář stojí. Vchází');
  x.type('Rybář stojí. Vchází žena');
  x.remote('Rybář stojí. Vchází žena', ['Rybář stojí. Vchází žena', 'Rybář stojí. Vchází žen ']);
  x.p.mergeConflicts = x.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }) as never);
  x.s.look();
  x.rest(200_000);
  x.remote('Rybář stojí. Vchází žen a Jana');
  x.rest();
  eq('taken out elsewhere, the word gone later: told', x.open(), [['Rybář stojí. Vchází žen a Jana', 'Rybář stojí. Vchází žena']]);
}
{
  // The same word is in the note already.
  const x = setup('Mlčí žena. Vchází');
  x.type('Mlčí žena. Vchází žena');
  x.remote('Mlčí žena. Vchází žena', ['Mlčí žena. Vchází žena', 'Mlčí žena. Vchází žen ']);
  x.rest();
  x.remote('Mlčí žena. Vchází žen a Jana');
  x.rest();
  eq('… a word that is there twice: told', x.open(), [['Mlčí žena. Vchází žen a Jana', 'Mlčí žena. Vchází žena']]);
}
{
  const x = takenOut();
  x.type('Rybář stojí. Vchází');
  x.remote('Rybář stojí. Vchází muž');
  x.rest();
  eq('… the user took it out: nothing to tell', [x.open(), x.t.said], [[], []]);
}
{
  const x = takenOut();
  x.remote('Rybář sedí. Vchází žena');
  x.type('Rybář sedí. Vchází');
  x.remote('Rybář sedí. Vchází muž');
  x.rest();
  eq('… also after a change of the other one elsewhere', [x.open(), x.t.said], [[], []]);
}
{
  const x = takenOut();
  x.p.research!.notes[0].text = 'Rybář stojí. Vchází';
  x.remote('Rybář stojí. Vchází muž');
  x.rest();
  eq('… also by a step back', [x.open(), x.t.said], [[], []]);
}
{
  const x = takenOut();
  x.type('Rybář stojí. Vchází žena.');
  x.rest(100_000);
  x.remote('Rybář stojí. Vchází žen a Jana.');
  x.rest();
  eq('… the user wrote on elsewhere: told all the same', x.open().some((c) => c.some((t) => t?.includes('žena'))), true);
}

// ------------------------------------------------------------------ slips put right, then a conflict (#810)
{
  /** The user writes `last` over `base`, the collaborator's `v` comes with a record of another place in it. */
  const ends = (base: string, mine: string[], v: string) => {
    const x = setup(base);
    for (const m of mine) x.type(m);
    x.remote(v, [v, `${v} Tam.`]);
    x.rest();
    return x;
  };
  /** Whether the text is in a record. */
  const kept = (x: ReturnType<typeof setup>, t: string) => x.open().some((c) => c.includes(t));
  const NOTE = 'Ranní mlha. Rybář čeká.';
  for (const base of [NOTE, 'Stará věta tu byla.']) {
    const how = base === NOTE ? '' : ', the user wrote the whole text before';
    const x = setup(base);
    if (base !== NOTE) x.type(NOTE);
    x.type('Ranní mlha. Rybář čeká. Z');
    x.remote('Ranní mlha hux. Rybář čeká. Z');
    x.type('Ranní mlha hux. Rybář čeká. Zv');
    x.remote('Ranní mlha hustá. Rybář čeká. Zv');
    x.type('Ranní mlha hustá. Rybář čeká. Zvx');
    x.remote('Ranní mlha hustá a. Rybář čeká. Zvx');
    x.type('Ranní mlha hustá a. Rybář čeká. Zvoní');
    x.type('Ranní mlha hustá a. Rybář čeká tu. Zvoní');
    x.remote('Ranní mlha hustá a. Rybář čeká tu. Zvoní', ['Ranní mlha hustá a. Rybář čeká tu. Zvoní', 'Ranní mlha hustá a. Rybář čeká tam. Zvoní']);
    x.rest();
    eq(`slips of both put right, then a conflict: one record of it${how}`, x.open(), [['Ranní mlha hustá a. Rybář čeká tu. Zvoní', 'Ranní mlha hustá a. Rybář čeká tam. Zvoní']]);
    x.type('Ranní mlha hustá a. Rybář čeká tu. Zvoní dál');
    x.remote('Ranní mlha hustá a. Rybář čeká tu. Zvoní dál', ['Ranní mlha hustá a. Rybář čeká tu. Zvoní dál', 'Ranní mlha hustá a. Rybář čeká tu. Zvoní pak']);
    x.rest();
    eq('… and another conflict within a minute: two records', x.open(), [
      ['Ranní mlha hustá a. Rybář čeká tu. Zvoní', 'Ranní mlha hustá a. Rybář čeká tam. Zvoní'],
      ['Ranní mlha hustá a. Rybář čeká tu. Zvoní dál', 'Ranní mlha hustá a. Rybář čeká tu. Zvoní pak'],
    ]);
  }
  const told = (name: string, base: string, mine: string[], v: string) => eq(`${name}: told`, kept(ends(base, mine, v), mine[mine.length - 1]), true);
  told('a word of the user taken out by the other one', NOTE, ['Ranní mlha. Rybář čeká. Zvoní zvon.'], 'Ranní mlha hustá. Rybář čeká. Zvoní.');
  told('… the same word is there elsewhere', NOTE, ['Ranní mlha. Rybář čeká. Ranní mlha.'], 'Ranní mlha hustá. Rybář čeká. Ranní.');
  told('… the user had written another one there first', NOTE, ['Ranní mlha. Rybář čeká. Zvx', 'Ranní mlha. Rybář čeká. Zvoní zvon.'], 'Ranní mlha hustá. Rybář čeká. Zvoní.');
  told('a sign of the user taken out by the other one', NOTE, ['Ranní mlha. Rybář čeká. Zvoní zvon?!'], 'Ranní mlha hustá. Rybář čeká. Zvoní zvon');
  told('… another sign instead', NOTE, ['Ranní mlha. Rybář čeká. Zvoní zvon?'], 'Ranní mlha. Rybář čeká. Zvoní zvon.');
  told('a word the user took out is back', 'Ranní mlha je. Rybář čeká.', ['Ranní mlha. Rybář čeká.', 'Ranní mlha. Rybář čeká tu.'], 'Ranní mlha je. Rybář čeká tu.');
  told('… the user wrote the whole text anew', 'Stará věta tu byla.', [NOTE], `Stará věta tu byla. ${NOTE}`);
  told('a sign the user took out is back', 'Ranní mlha! Rybář čeká.', ['Ranní mlha. Rybář čeká.', 'Ranní mlha. Rybář čeká tu.'], 'Ranní mlha! Rybář čeká tu.');
  told('words put in another order by the user are as before', 'Stojí tam pes a kůň.', ['Stojí tam kůň a pes.', 'Stojí tam kůň a pes. Tma.'], 'Stojí tam pes a kůň. Tma.');
  told('the user only took out, a word of the others is gone', 'Ranní mlha je. Rybář čeká.', ['Ranní mlha. Rybář čeká.'], 'Mlha. Rybář čeká.');
  told('the word of the user in two pieces', 'Vchází', ['Vchází žena'], 'Vchází žen a Jana');
  told('a word moved by the user, taken out by the other one', 'žena stojí. Vchází', ['žena stojí. Vchází žena', 'stojí. Vchází žena', 'stojí. Vchází žena tam'], 'stojí. Vchází tam');
  told('a word of the others taken out, nothing instead: maybe not by its writer', 'Vchází žena', ['Vchází žena tu'], 'Vchází tu');
  {
    // (The moved one is gone, and the user wrote on.)
    const x = setup('žena stojí. Vchází');
    for (const m of ['žena stojí. Vchází žena', 'stojí. Vchází žena']) x.type(m);
    x.remote('stojí. Vchází');
    x.type('stojí. Vchází tam');
    x.remote('stojí. Vchází tam', ['stojí. Vchází tam', 'stojí. Vchází tu']);
    x.rest();
    eq('a moved word of the user gone, then written on: told', kept(x, 'stojí. Vchází žena'), true);
  }
  {
    // (The other one's word of long ago, in no window any more: a record has it, and the user writes on.)
    const x = setup('Rybář čeká u loďky. Konec.');
    x.type('Rybář čeká u loďky. Konec. Z');
    x.type('Rybář čeká u loďky. Konec. Zv');
    x.remote('Rybář čeká na člunu. Konec. Zv', ['Rybář čeká na člunu. Konec. Zv', 'Rybář čeká u loďky. Konec. Zv']);
    x.type('Rybář čeká na člunu. Konec. Zvo');
    x.rest();
    eq('a record with the text there was, then written on: it stays', x.open().some((c) => c.some((t) => t?.includes('u loďky'))), true);
  }
  {
    const x = setup(NOTE);
    x.type('Ranní mlha. Rybář čeká. Zvoní zvon.');
    x.remote('Ranní mlha. Rybář čeká. Zvoní zvon.', ['Ranní mlha. Rybář čeká. Zvoní zvon.', 'Ranní mlha. Rybář čeká. Zvoní Jan.']);
    x.rest(4_000);
    x.p.mergeConflicts = [];
    x.s.look();
    x.rest(4_000);
    x.type('Ranní mlha. Rybář čeká. Zvoní zvon. Tiše');
    x.remote('Ranní mlha. Rybář čeká. Zvoní. Tiše', ['Ranní mlha. Rybář čeká. Zvoní. Tiše', 'Ranní mlha. Rybář stojí. Zvoní. Tiše']);
    x.rest();
    eq('a word of the user written before the notice, taken out after it: told', x.open().some((c) => c.some((t) => t?.includes('zvon'))), true);
  }
  told('… the word added at the end first', NOTE, ['Ranní mlha. Rybář čeká. Hustá mlha.', 'Ranní. Rybář čeká. Hustá mlha.'], 'Ranní. Rybář čeká. Hustá.');
  told('a word written once more after another one was grown from it', 'Stojí les. Konec.', ['Stojí lesní. Konec.', 'Stojí lesní. Konec. Za ním les.'], 'Stojí lesní. Konec. Za ním.');
  told('… the other one first, the user\'s stays', 'Stojí les. Konec.', ['Stojí les. Konec. Za ním les.', 'Stojí lesní. Konec. Za ním les.'], 'Stojí lesní. Konec. Za ním.');
  told('two words written over at once, one of them as the user\'s own', NOTE, ['Ranní mlha. Rybář čeká. Hustá mlha.', 'Ranní bílá mlha. Rybář čeká. Hustá mlha.', 'Ranní kouř. Rybář čeká. Hustá mlha.'], 'Ranní kouř. Rybář čeká. Hustá.');
  /** `from` and then `more` letter by letter. */
  const letters = (from: string, more: string) => [...more].map((_, i) => from + more.slice(0, i + 1));
  for (const [mine, theirs] of [['12:30', '12:45'], ['12:30', '13:30'], ['1,5', '1,8']])
    told(`a time or a number of the user changed (${mine}, ${theirs})`, 'Sraz u mostu.', letters('Sraz u mostu.', ` Klapka ${mine} ráno`), `Sraz u mostu. Klapka ${theirs} ráno`);
  told('a word of the others there before, written before by the user', 'Vchází Jana.', ['Vchází žJana.', 'Vchází ž Jana.', 'Vchází žena Jana.'], 'Vchází žena.');
  for (const [base, mine, theirs, then, v] of [
    ['Vchází', 'Vchází žena', 'Vchází ženka', 'Vchází ženka stojí', 'Vchází stojí'],
    ['Roste les.', 'Roste les. Za ním les', 'Roste les. Za ním lesy', 'Roste les. Za ním lesy stojí', 'Roste les. Za ním stojí'],
  ]) {
    const x = setup(base);
    x.type(mine);
    x.remote(theirs);
    x.type(then);
    x.remote(v, [v, `${v} Tam.`]);
    x.rest();
    eq(`a letter of the other one within the user's word, then all of it gone (${then}): told`, kept(x, then), true);
  }
  {
    const x = setup('mlha tu.');
    x.type('mlha tu. Hustá mlha.');
    x.type('A mlha tu. Hustá mlha.');
    x.remote('A mlha tu. Hustá.');
    x.type('A tu. Hustá.');
    x.remote('A tu. Hustá.', ['A tu. Hustá.', 'A tam. Hustá.']);
    x.rest();
    eq('… also at the beginning', kept(x, 'A mlha tu. Hustá mlha.'), true);
  }
  {
    // (The record is taken out, all of it being there; the user writes more than a minute later.)
    const x = setup('Vchází');
    x.type('Vchází zvon');
    x.remote('Vchází zvon', ['Vchází zvon', 'Vchází']);
    x.rest(70_000);
    x.type('Vchází zvon tu');
    x.remote('Vchází Jan tu');
    x.rest();
    eq('a word whose record was taken out here, written on a minute later, then taken out by the other one: told', x.open().some((c) => c.some((t) => t?.includes('zvon'))), true);
  }
  {
    // (A short word: the first letter of another one written later is not it.)
    const x = setup('Vchází');
    x.type('Vchází a zvon');
    x.remote('Vchází a zvon', ['Vchází a zvon', 'Vchází']);
    x.rest(70_000);
    for (const m of ['Vchází a zvon ', 'Vchází a zvon a', 'Vchází a zvon an', 'Vchází a zvon ano']) x.type(m);
    x.remote('Vchází zvon ano');
    x.rest();
    eq('… a short word, another one beginning with it written since: told', x.open().some((c) => c.some((t) => t?.includes('a zvon'))), true);
  }
  {
    // (The other one took out the user's, the user then the other same one.)
    const x = setup(NOTE);
    x.type('Ranní mlha. Rybář čeká. Hustá mlha.');
    x.remote('Ranní mlha. Rybář čeká. Hustá.');
    x.type('Ranní. Rybář čeká. Hustá.');
    x.remote('Ranní. Rybář čeká. Hustá.', ['Ranní. Rybář čeká. Hustá.', 'Ranní. Rybář stojí. Hustá.']);
    x.rest();
    eq('a word of the user taken out, then the same one elsewhere by them: told', kept(x, 'Ranní mlha. Rybář čeká. Hustá mlha.'), true);
  }
  for (const v of ['Vchází Jana stojí', 'Vchází stojí']) {
    const x = setup('Vchází');
    x.type('Vchází žena');
    x.remote('Vchází ženax');
    x.type('Vchází ženax stojí');
    x.remote(v, [v, `${v} Tam.`]);
    x.rest();
    eq(`a letter of the other one at the user's word, then all of it gone (${v}): told`, kept(x, 'Vchází ženax stojí'), true);
  }
  {
    const x = setup('Mlha. Rybář.');
    x.type('Mlha. Rybář. Z');
    x.remote('Mlha hux. Rybář. Z');
    x.remote('Mlha hux. Rybář čekx. Z');
    x.type('Mlha hux. Rybář čekx. Zvon');
    x.remote('Mlha hustá. Rybář čeká. Zvon', ['Mlha hustá. Rybář čeká. Zvon', 'Mlha hustá. Rybář čeká. Zvon Tam.']);
    x.rest();
    eq('slips of two others put right: the one record', x.open(), [['Mlha hustá. Rybář čeká. Zvon', 'Mlha hustá. Rybář čeká. Zvon Tam.']]);
  }
  {
    const x = setup('Stará věta.');
    x.type('Mlha. Z');
    x.remote('Mlha.x Z');
    x.type('Mlha.x Zv');
    x.remote('Mlha. Zv', ['Mlha. Zv', 'Mlha. Zv Tam.']);
    x.rest();
    eq('a slip of the other one only taken out: the one record', x.open(), [['Mlha. Zv', 'Mlha. Zv Tam.']]);
  }
  {
    // (Which „z“ was taken out is known by its place: the other one's stands far from it.)
    const x = setup('Stará věta.');
    x.type('Rybář čeká na břehu.');
    x.remote('Mlha z lesa. Rybář čeká na břehu.');
    x.type('Mlha z lesa. Rybář čeká na břehu. Šel ');
    x.type('Mlha z lesa. Rybář čeká na břehu. Šel z');
    x.remote('Mlhy z lesa. Rybář čeká na břehu. Šel z');
    x.type('Mlhy z lesa. Rybář čeká na břehu. Šel ');
    x.type('Mlhy z lesa. Rybář čeká na břehu. Šel ven');
    x.remote('Mlhy z lesa. Rybář čeká na břehu. Šel ven', ['Mlhy z lesa. Rybář čeká na břehu. Šel ven', 'Mlhy z lesa. Rybář čeká na břehu. Šel tam']);
    x.rest();
    eq('a letter the user put in and out, the same one elsewhere: the one record', x.open(), [['Mlhy z lesa. Rybář čeká na břehu. Šel ven', 'Mlhy z lesa. Rybář čeká na břehu. Šel tam']]);
  }
  {
    // (The other one took a word of the user's, there in both of their texts.)
    const x = setup('Stará věta.');
    x.type('Mlha. Zvon');
    x.remote('Mlha hux. Zvon');
    x.type('Mlha hux. Zvon zní');
    x.remote('Mlha hustá. Zvon zní');
    x.type('Mlha hustá. Zvon zní dál');
    x.remote('Mlha hustá. Pes zní dál', ['Mlha hustá. Pes zní dál', 'Mlha hustá. Kos zní dál']);
    x.rest();
    eq('a word of the user taken out, it was in several texts of theirs: the last one is told, once', [kept(x, 'Mlha hustá. Zvon zní dál'), x.open().length], [true, 2]);
  }
  {
    // (A step back of the user brought the word in again: it is theirs.)
    const x = setup('Ranní mlha je. Rybář čeká.');
    x.type('Ranní mlha. Rybář čeká.');
    x.p.research!.notes[0].text = 'Ranní mlha je. Rybář čeká.';
    x.type('Ranní mlha je. Rybář čeká tu.');
    x.remote('Ranní mlha. Rybář čeká tu.', ['Ranní mlha. Rybář čeká tu.', 'Ranní mlha. Rybář čeká tu. Tam.']);
    x.rest();
    eq('a word the user put in again by a step back, taken out by the other one: told', kept(x, 'Ranní mlha je. Rybář čeká tu.'), true);
  }
  {
    // (Taken out by the other one, and once more by the user.)
    const x = setup('Vchází');
    x.type('Vchází pes zvon');
    x.remote('Vchází zvon');
    x.type('Vchází zvon tu');
    x.remote('Vchází pes zvon tu');
    x.type('Vchází zvon tu');
    x.remote('Vchází zvon tu', ['Vchází zvon tu', 'Vchází zvon tam']);
    x.rest();
    eq('a word of the user back, and taken out by them: no record of it', x.open(), [['Vchází zvon tu', 'Vchází zvon tam']]);
  }
}

// ------------------------------------------------------------------ a time, a number, a word with a sign in it: one word (#821)
{
  const parted: [string, string][] = [
    ['Sraz je v 12:30.', 'Sraz je v 12 a 15:30.'],
    ['Stojí 1,5 koruny.', 'Stojí 1 a 2,5 koruny.'],
    ['Dne 12.10. ráno.', 'Dne 12. a 13.10. ráno.'],
    ['Přijel česko-slovenský vlak.', 'Přijel česko a moravsko-slovenský vlak.'],
    ['Hraje O’Neill sám.', 'Hraje O a Mc’Neill sám.'],
  ];
  for (const [was, now] of parted) {
    const more = [now, `Ráno. ${now}`, `${now} Večer.`, `Ráno. ${now} Večer.`];
    eq(`„${was}“ is not in „${now}“, nor with something elsewhere`, [more.map((t) => allIn(was, t)), more.map((t) => lostIn(was, t).length)], [[false, false, false, false], [1, 1, 1, 1]]);
  }
  const whole: [string, string][] = [
    ['Sraz je v 12:30.', 'Ráno. Sraz je dnes v 12:30 tady. Večer.'],
    ['Sraz je v 12:30.', 'Sraz je v 10:00 a v 12:30. Večer.'],
    ['Stojí 1,5 koruny.', 'Dnes stojí asi 1,5 koruny. Stojí 1,5 koruny.'],
    ['Přijel česko-slovenský vlak.', 'Ráno. Přijel nový česko-slovenský vlak. Večer.'],
    ['Jana, Petr a pes.', 'Ráno. Jana, Eva, Petr a pes. Večer.'],
    ['Ano. Ne.', 'Ráno. Ano. Snad. Ne. Večer.'],
    ['Od 5 do 7.', 'Dnes. Od 5 hodin do 7. Tady.'],
  ];
  for (const [was, now] of whole) eq(`„${was}“ is in „${now}“`, [allIn(was, now), lostIn(was, now)], [true, []]);
  // The user's time, a collaborator's made of it and a change elsewhere: told.
  for (const [mine, theirs] of [['Sraz je v 12:30. Mlha.', 'Sraz je v 12 a 15:30. Hustá mlha.'], ['Hraje česko-slovenský tým. Mlha.', 'Hraje česko a moravsko-slovenský tým. Hustá mlha.']]) {
    const x = setup('Mlha.');
    x.type(mine);
    x.remote(theirs, [theirs, `${theirs} Tam.`]);
    x.rest();
    eq(`„${mine}“ made „${theirs}“ by the other one: told`, x.open().some((c) => c.includes(mine)), true);
  }
}

// ------------------------------------------------------------------ a record taken out, then a word gone (#811)
{
  // „sám“ written letter by letter, a text of the two others has „s“ of its own.
  const [t1, t2] = ['Jana s dítětem. Mlha.', 'Petr. Mlha.'];
  for (const [name, keys] of [['sám', [' s', ' sá', ' sám']], ['a pes', [' a', ' a p', ' a pes']]] as const) {
    const one = name === 'sám' ? t1 : t1.replace(' s ', ' a ');
    const x = setup('Mlha.');
    // (The user sees the others' words there while writing on.)
    const both = one.replace(' Mlha.', ' Petr. Mlha.');
    x.type(`Mlha.${keys[0]}`);
    x.remote(`${both}${keys[0]}`);
    for (const k of keys.slice(1)) x.type(`${both}${k}`);
    const all = `${both} ${name}`;
    x.remote(all, [one, t2]);
    x.rest();
    eq(`„${name}“ by letters, the two others' texts are both there: no record`, x.open(), []);
    x.remote(all.replace(' Petr.', ''));
    x.rest();
    eq(`„${name}“ … then a word of one of them is gone: told`, x.open().some((c) => c.some((t) => t?.includes('Petr'))), true);
  }
}
for (const [name, then, split, want] of [
  ['two of their words at once', 'Mlha. zvon', 'Mlha. zv Jan on', true],
  ['all of theirs', 'Mlha.', 'Mlha tu.', false],
] as const) {
  const x = setup('Mlha.');
  x.type('Mlha. zvon starý velký');
  x.remote('Mlha. zvon starý velký', ['Mlha. zvon starý velký', 'Mlha.']);
  x.rest(6_000);
  eq('all of it is there: the record is taken out', x.open(), []);
  // (Not by letters: a piece marked and deleted.)
  x.type(then);
  x.rest(6_000);
  x.remote(split);
  x.rest();
  eq(`the user takes out ${name}, the other one changes the rest: ${want ? 'the user\'s word is told' : 'nothing is told'}`, x.open().some((c) => c.some((t) => t?.includes('zvon') && !t.includes('starý'))) || x.open(), want || []);
}

// ------------------------------------------------------------------ what a closed window left (#809)
for (const how of ['put right', 'only read', 'not shown', 'written on', 'written on again'] as const) {
  const p: Project = newProject([]);
  const now = 'Mlha. loďka';
  p.research = { notes: [{ ...newNote({ text: now }), id: 'n1' }], refs: [], cites: [] } as never;
  let [time, readOnly] = [0, false];
  let jobs: { at: number; f: () => void }[] = [];
  const looked: string[][] = [];
  const s = new SamePlace({
    project: () => p,
    readOnly: () => readOnly,
    changed: () => {},
    say: () => {},
    left: () => ({ clients: ['7'], at: [{ place: PLACE, base: 'Mlha.', edits: [{ v: '7:1', was: 'Mlha.', now: 'Mlha. zvon' }], records: [] }] }),
    looked: (c) => void looked.push([...c]),
    ordinary: () => false,
    behind: () => how === 'not shown',
    now: () => time,
    later: (f, ms) => {
      const j = { at: time + ms, f };
      jobs.push(j);
      return () => void (jobs = jobs.filter((x) => x !== j));
    },
  });
  const write = (text: string, mine: boolean) => {
    const note = (p.research as unknown as { notes: { text: string }[] }).notes[0];
    const was = note.text;
    if (!mine) s.before();
    note.text = text;
    if (mine) s.typed(PLACE, text, was);
    else {
      keepOverwritten(p, PLACE, text, `${now} b`);
      s.look();
    }
  };
  const run = () => {
    for (let j; (j = jobs.sort((a, b) => a.at - b.at)[0]); ) (jobs.shift(), (time = Math.max(time, j.at)), j.f());
  };
  if (how === 'written on again') {
    // (Before all has come they wrote there, and it was over.)
    write(`${now} a`, true);
    write(`Ráno. ${now} a`, false);
    run();
  }
  s.opened();
  eq(`${how}: not before everything has come`, [looked, p.mergeConflicts?.length ?? 0], [[], how === 'written on again' ? 1 : 0]);
  if (how === 'only read') readOnly = true;
  if (how === 'written on' || how === 'written on again') {
    time += 1_000;
    write(how === 'written on' ? `${now} a` : `Ráno. ${now} a pes`, true);
  }
  run();
  const told = (p.mergeConflicts ?? []).some((c) => [c.kept, c.other].includes('Mlha. zvon'));
  eq(`${how}: ${how === 'only read' || how === 'not shown' ? 'nothing changed, looked at another time' : 'the word is told, looked at'}`, [told, looked], how === 'only read' || how === 'not shown' ? [false, []] : [true, [['7']]]);
}
/** The project opened with `now` in the field, `edits` and `records` of a closed window; the open records then. */
const reopened = (now: string, edits: { v: string; was: string; now: string }[], record?: [string, string]) => {
  const p: Project = newProject([]);
  p.research = { notes: [{ ...newNote({ text: now }), id: 'n1' }], refs: [], cites: [] } as never;
  if (record) keepOverwritten(p, PLACE, ...record);
  const jobs: (() => void)[] = [];
  const s = new SamePlace({
    project: () => p,
    changed: () => {},
    say: () => {},
    left: () => ({ clients: ['7'], at: [{ place: PLACE, base: 'Mlha.', edits, records: (p.mergeConflicts ?? []).map((c) => c.id) }] }),
    ordinary: () => false,
    now: () => jobs.length * 1_000_000,
    later: (f) => (jobs.push(f), () => {}),
  });
  s.opened();
  jobs[0]();
  return (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.kept, c.other]);
};
{
  const zvon = { v: '7:1', was: 'Mlha.', now: 'Mlha. zvon' };
  eq('a word gone before the last letter, the last text is there: told', reopened('Mlha. s', [zvon, { v: '7:2', was: 'Mlha.', now: 'Mlha. s' }]).some((c) => c.includes('Mlha. zvon')), true);
  // (Nobody would notice a word that goes later, once this window is closed too.)
  const pair: [string, string] = ['Mlha. zvon', 'Mlha. loďka'];
  eq('a record left open, all of it is in the text: it stays', reopened('Mlha. zvon loďka', [zvon], pair), [pair]);
}
{
  // A long text put in at once (also in a project nobody shares).
  const x = setup('');
  const long = Array.from({ length: 8000 }, (_, i) => `slov${i}`).join(' ').slice(0, 50_000);
  const t0 = cpuMs();
  x.type(long);
  x.type('');
  const ms = cpuMs() - t0;
  console.log(`TIME a text of 50000 characters put in and taken out: ${Math.round(ms)} ms`);
  eq('a text of 50000 characters put in and taken out: at once', ms < 500 || ms, true);
}

// ------------------------------------------------------------------ a record told besides (#703, D-249)
{
  const x = setup();
  const [short, gone] = [text(' a'), text(' a okno do dvora')];
  x.type(short);
  x.type(text(' a za barem'));
  x.p.mergeConflicts = [{ id: 'mc-1abcdef', state: 'open', kind: 'value', place: PLACE, kept: short, other: gone, at: '2026-12-27T00:00:00.000Z' }];
  x.s.look();
  x.rest();
  eq('told besides at a place just written in: left as it is, nothing said', [x.p.mergeConflicts, x.t.said, x.t.changes, x.t.jobs.length], [[{ id: 'mc-1abcdef', state: 'open', kind: 'value', place: PLACE, kept: short, other: gone, at: '2026-12-27T00:00:00.000Z' }], [], 0, 0]);
  // (Beside one of the merging: that one is put right as ever, without a word about the other.)
  x.type(text(' a za b'));
  x.type(text(' a za barem'));
  x.remote(text(' a za barem'), [text(' a za b'), text(' i')]);
  x.rest();
  const open = x.p.mergeConflicts!.filter((c) => c.state === 'open').map((c) => [c.kept, c.other]);
  eq('… beside one of the merging: only that one is put right', [open, x.t.said], [[[short, gone], [text(' a za barem'), text(' i')]], [CLASH_MSG]]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
