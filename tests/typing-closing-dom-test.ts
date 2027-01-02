// Whoever closes the window right after the last letter (#809): what is not in the text is in the records – at the latest
// once the project is open again. See `typing-closing.ts`.
import { conflictId, deleteConflicts, valueConflictId } from '../src/conflicts';
import { cpuMs } from './cputime';
import { one, type How } from './typing-closing';
import { Clock, Device, end, eq, FIELDS, opened, PUSH_MS } from './typing-places';

const runs = (how: How, list: readonly number[], name: string) => {
  const bad = { lost: [] as string[], differ: [] as string[], again: [] as string[] };
  let [records, more] = [0, 0];
  for (const k of list) {
    const r = one(k, how);
    records += r.records;
    more += r.more;
    if (r.lost.length) bad.lost.push(`${r.lost.join()} ${r.say}`);
    if (r.differ) bad.differ.push(r.say);
    if (r.again.length) bad.again.push(`${r.again.join()} ${r.say}`);
  }
  eq(`${name}: words nowhere, devices that differ, something new when opened once more`, bad, { lost: [], differ: [], again: [] });
  eq(`… and few records (${records} in ${list.length} runs), no more of them than before it was opened again (${more})`, [records <= 5 * list.length || records, more <= 0 || more], [true, true]);
};
const from = (k: number, n: number) => Array.from({ length: n }, (_, i) => k + i);
// (The first of each lost a word before #809.)
runs('closed', [1234, 1279, ...from(3000, 30)], 'all close their windows within 2.5 s');
runs('crash', [1234, 1279, ...from(3030, 20)], 'all the windows just stop');
runs('back', [20944, ...from(3050, 20)], 'one of them closes it and comes back');

// Two people at places of their own, slips put right, both close at once: no record, nothing said, no other text.
{
  const NOTE = 'Ranní mlha leží nad řekou a rybář čeká u starého mostu.';
  for (const [how, crash] of [['closed', false], ['stopped', true]] as const) {
    const clock = new Clock();
    let all = opened([1, 2].map((id) => new Device(clock, id, () => 300, true, () => 0)), FIELDS[0], NOTE);
    const keys = [' hustx<á a bíq<lá', ' a nový člx<un'];
    all.forEach((d, i) => {
      d.caret = i ? NOTE.length : 'Ranní mlha'.length;
      [...keys[i]].forEach((c, j) => clock.at(100 + i * 60 + j * 150, () => d.key(c)));
      clock.at(100 + keys[i].length * 150 + PUSH_MS + 200, () => d.close(crash));
    });
    clock.run();
    eq(`places of their own, ${how}: beside the text the database gets one row of its client and the versions`, all.map((d) => [d.stored.filter((x) => x.startsWith('c')).length, d.stored.filter((x) => !/^(c\d+|\d+:\d+)$/.test(x))]), [[1, []], [1, []]]);
    for (const time of ['opened again', 'and once more']) {
      all = all.map((d) => d.reopen(d.e.doc.clientID + 10));
      clock.run();
      const want = 'Ranní mlha hustá a bílá leží nad řekou a rybář čeká u starého mostu. a nový člun';
      eq(`places of their own, ${how}, ${time}: the text, no record, nothing said`, all.map((d) => [d.text, d.records(), d.told]), [1, 2].map(() => [want, [], []]));
      all.forEach((d) => d.close());
    }
  }
}

// The user takes the record out, or a colleague the word: it does not come back when the project is opened again.
for (const how of ['record', 'word'] as const) {
  const NOTE = 'Ranní mlha leží nad řekou.';
  const clock = new Clock();
  let all = opened([1, 2].map((id) => new Device(clock, id, () => 300, true, () => 0)), FIELDS[0], NOTE);
  const words = how === 'record' ? [' zvon', ' loďka'] : [' zvon', ''];
  all.forEach((d, i) => {
    d.caret = NOTE.length - 1;
    [...words[i]].forEach((c, j) => clock.at(100 + i * 40 + j * 150, () => d.key(c)));
  });
  if (how === 'word') {
    // (Read whole, then taken out letter by letter; its writer's window is closed by then.)
    clock.at(1_400, () => all[0].close());
    for (let i = 0; i < 5; i++) clock.at(2_500 + i * 150, () => {
      if (!i) all[1].caret = all[1].text.indexOf(' zvon') + 5;
      all[1].key('<');
    });
  } else clock.at(1_100, () => all[0].close());
  clock.run();
  if (how === 'record') {
    eq('the word of the one who closed is in a record', all[1].records().length > 0 || all[1].text, true);
    all[1].decides();
    clock.run();
  }
  const text = all[1].text;
  all[1].close();
  all = all.map((d) => d.reopen(d.e.doc.clientID + 10));
  clock.run();
  eq(`a ${how} taken out knowingly does not come back`, all.map((d) => [d.text, d.records(), d.told]), [1, 2].map(() => [text, [], []]));
}
/** Two people on one note, everything there and read. */
const NOTE = 'Ranní mlha leží nad řekou.';
const two = (n = 2) => {
  const clock = new Clock();
  const all = opened([1, 2, 3].slice(0, n).map((id) => new Device(clock, id, () => 60, true, () => 0)), FIELDS[0], NOTE);
  const type = (d: Device, at: number, keys: string, after: string, gap = 150) => {
    [...keys].forEach((c, j) => clock.at(at + j * gap, () => {
      if (!j) d.caret = d.text.indexOf(after) + after.length;
      d.key(c);
    }));
  };
  return { clock, all, type };
};
// What was written last is known also when the text before it is there for long, and when the project is opened long after.
for (const minutes of [0, 2, 15]) {
  for (const lossy of [false, true]) {
    const { clock, all, type } = two();
    type(all[1], 0, ' hodiny', 'mlha');
    clock.run();
    // (The first word at once, as one edit; then on.)
    type(all[0], minutes * 60_000 + 100, ' zvon', 'řekou', 20);
    type(all[0], minutes * 60_000 + 600, ' zní dál', 'zvon');
    // (All the letters are in the document, what the last ones were written over is not in the database.)
    clock.at(minutes * 60_000 + 600 + 7 * 150 + (lossy ? PUSH_MS + 10 : 10), () => all[0].close(lossy, lossy));
    clock.run();
    type(all[1], minutes * 60_000 + 1_000, ' a pára', 'Ranní');
    clock.run();
    const back = all[0].reopen(11);
    clock.run();
    const was = 'Ranní mlha hodiny leží nad řekou';
    eq(`written ${minutes} min after what was there, opened ${minutes} min later${lossy ? ', the last rows lost' : ''}: all the window wrote last`, back.left, [[`${was}.`, `${was} zvon zní dál.`]]);
    eq('… nothing to put right', [back.text, back.records(), back.told], ['Ranní a pára mlha hodiny leží nad řekou zvon zní dál.', [], []]);
  }
}
// … also when a letter was written meanwhile elsewhere, over what another one left there long ago.
{
  const { clock, all, type } = two();
  const [a, b] = all;
  const at = (d: Device, t: number, i: number) => clock.at(t, () => void (d.field = FIELDS[i]));
  b.field = FIELDS[1];
  type(b, 0, ' hodiny', 'mlha');
  clock.run();
  b.field = FIELDS[0];
  const t0 = 15 * 60_000;
  type(a, t0, ' zvon', 'řekou', 20);
  at(a, t0 + 400, 1);
  type(a, t0 + 410, 's', 'řekou');
  at(a, t0 + 700, 0);
  type(a, t0 + 710, ' pes', 'zvon', 20);
  clock.at(t0 + 1_000, () => a.close());
  // (As if that text was kept when it came, long ago – not only now when it was written over.)
  clock.at(t0 + 1_000, () => {
    for (const [id, r] of a.disk) if (id.startsWith(`${b.e.doc.clientID}:`)) a.disk.set(id, { ...r, t: r.t - t0 });
  });
  type(b, t0 + 4_000, ' a pára', 'Ranní');
  clock.run();
  const back = a.reopen(11);
  clock.run();
  eq('a letter written elsewhere over an old text: all the window wrote last here', back.left, [[NOTE, 'Ranní mlha leží nad řekou zvon pes.']]);
}
// Its last letters went over a version not read yet: what came with that one is not the user's.
{
  const { clock, all, type } = two();
  const [a, b] = all;
  type(a, 100, ' zvon', 'řekou');
  type(b, 410, ' a pára', 'Ranní', 20);
  clock.at(800, () => a.close());
  clock.run();
  const back = a.reopen(11);
  clock.run();
  eq('the last letters over a version not read yet: only what the user wrote', [back.left, back.text, back.records()], [[[NOTE, 'Ranní mlha leží nad řekou zvon.']], 'Ranní a pára mlha leží nad řekou zvon.', []]);
}
// The user decided, then wrote one more word at once and closed: only that one is looked at.
{
  const { clock, all, type } = two();
  type(all[0], 0, ' zvon', 'řekou');
  clock.run();
  all[0].decides();
  clock.run();
  type(all[0], 100, ' pes', 'zvon', 10);
  clock.at(400, () => all[0].close());
  type(all[1], 3_000, ' a pára', 'Ranní');
  clock.run();
  const back = all[0].reopen(11);
  clock.run();
  eq('written after the decision: looked at, what was before it not', back.left, [['Ranní mlha leží nad řekou zvon.', 'Ranní mlha leží nad řekou zvon pes.']]);
}
// Taken out by one who saw it, while a third one writes elsewhere: the two are merged, and it is an ordinary edit still.
for (const first of [1, 2]) {
  const { clock, all, type } = two(3);
  type(all[0], 0, ' zvon', 'řekou');
  clock.at(900, () => all[0].close());
  clock.run();
  type(all[first], 3_000, '<<<<<', 'zvon', 100);
  type(all[3 - first], 3_020, ' a pára', 'Ranní', 100);
  clock.run();
  const text = all[1].text;
  eq('… the two texts are merged', text, 'Ranní a pára mlha leží nad řekou.');
  const back = all[0].reopen(11);
  clock.run();
  eq(`taken out by the ${first}. of the others, the other one writing elsewhere: no record, nothing said`, [back.text, back.records(), back.told], [text, [], []]);
}
// Its record decided about and deleted from the list meanwhile: it does not come back. One only taken out (an app put it
// right): nobody decided, the word is told.
for (const how of ['decided about and deleted', 'only taken out'] as const) for (const i of [0, 1]) {
  const { clock, all, type } = two();
  const [a, b] = [all[i], all[1 - i]];
  const words = [' zvon', ' loďka'];
  type(all[0], 0, words[0], 'řekou');
  type(all[1], 20, words[1], 'řekou');
  clock.at(960, () => a.close());
  clock.run();
  const had = b.records().length;
  if (how === 'only taken out') b.p.mergeConflicts = b.p.mergeConflicts!.map((c) => ({ id: c.id, state: 'gone' }));
  else {
    for (const c of b.p.mergeConflicts!) c.res = { how: 'edited', chosen: 'x' };
    b.decides();
    clock.run();
    deleteConflicts(b.p, b.p.mergeConflicts!.map((c) => c.id));
  }
  b.changed();
  clock.run();
  eq(`… the ${i + 1}. closed: the list is empty`, [had > 0, b.records()], [true, []]);
  const back = a.reopen(11);
  clock.run();
  if (how === 'only taken out') eq(`a record only taken out, the ${i + 1}. closed: their word is there or told`, [back.text, ...back.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])].some((t) => t.includes(words[i])), true);
  else eq(`a record decided about and deleted, the ${i + 1}. closed: not made again`, [back.records(), back.told], [[], []]);
}
// The same, with the record put right by the other window before that (the document names no versions of such a one).
let withRecord = 0;
let wroteAgain = 0;
const texts = (d: Device) => [d.text, ...d.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])].join(' | ');
for (const field of [FIELDS[0], FIELDS[2]]) for (const i of [0, 1]) for (const from of [20, 200, 420, 640]) for (const [words, gap] of [[' loďka a pes', 150], [' loďka a pes', 170], [' loďka', 300]] as const) {
  const { clock, all, type } = two();
  for (const d of all) d.field = field;
  const [a, b] = [all[i], all[1 - i]];
  type(a, 0, ' zvon', 'řekou');
  type(b, from, words, 'řekou', gap);
  clock.at(from + (words.length - 1) * gap + PUSH_MS + 20, () => b.close());
  clock.run();
  a.close();
  const other = b.reopen(21);
  clock.run();
  const had = other.records().length;
  if (had) withRecord++;
  for (const c of other.p.mergeConflicts ?? []) if (c.state === 'open') c.res = { how: 'edited', chosen: 'x' };
  other.decides();
  clock.run();
  deleteConflicts(other.p, (other.p.mergeConflicts ?? []).map((c) => c.id));
  other.changed();
  clock.run();
  other.close();
  const back = a.reopen(11);
  clock.run();
  eq(`${field.name}: put right by the ${i + 1}., decided about and deleted by the other one („${words}“ from ${from}, ${gap}; ${had ? 'a record' : 'none'}): not made again`, [back.records(), back.told], [[], []]);
  // The text as it was, then the very same words written once more, both close: what was decided is no answer to this.
  const last = other.reopen(31);
  clock.run();
  // (A scene's synopsis taken out is gone as a whole: a version after that goes on from nothing.)
  if (field === FIELDS[2]) back.put('');
  clock.run();
  back.put(NOTE);
  clock.run();
  if (back.text !== NOTE || last.text !== NOTE) continue;
  type(back, 0, ' zvon', 'řekou');
  type(last, from, words, 'řekou', gap);
  clock.at(4 * 150 + PUSH_MS + 20, () => back.close());
  clock.at(from + (words.length - 1) * gap + PUSH_MS + 20, () => last.close());
  clock.run();
  const both = [back.reopen(41), last.reopen(51)];
  clock.run();
  if (had) wroteAgain++;
  eq('… the same written once more: every word is there or told, the same on both', [both.map((d) => `zvon${words}`.split(' ').filter((x) => !texts(d).includes(x))), both[0].records()], [[[], []], both[1].records()]);
}
eq('… written once more in some of these that had a record', wroteAgain > 3 || wroteAgain, true);
eq('… some of these had a record to decide about', withRecord > 3 || withRecord, true);
// Taken out by an app first, made again and only then decided about: known all the same.
{
  let asked = 0;
  for (const i of [0, 1]) for (const from of [0, 20, 60, 130]) {
    const { clock, all, type } = two();
    const [a, b] = [all[i], all[1 - i]];
    type(a, 0, ' zvon', 'řekou');
    type(b, from, ' loďka', 'řekou');
    clock.at(960, () => a.close());
    clock.run();
    if (b.text.includes('zvon')) continue;
    const id = valueConflictId('value', b.field.place, 'Ranní mlha leží nad řekou zvon.', b.text);
    const gone = [...(b.p.mergeConflicts ?? []).map((c) => c.id), id].filter((x, j, l) => l.indexOf(x) === j);
    b.p.mergeConflicts = [...gone.map((x) => ({ id: x, state: 'gone' })), { id: conflictId([id, 'again']), state: 'gone', res: { chosen: 'x' } }] as never;
    b.changed();
    clock.run();
    const back = a.reopen(11);
    clock.run();
    asked += back.answers.length;
    eq(`made again and decided about, the ${i + 1}. closed, ${from} ms: not told once more`, [back.records(), back.told], [[], []]);
  }
  eq('… asked in some of these', asked > 1 || asked, true);
}
// The same two texts met, were decided about and deleted, everything put back; then met again and the windows closed at
// once: the document makes no record (it knows that pair), so the closed window has to tell its word.
{
  let missing = 0;
  let asked = 0;
  for (const cleared of [false, true]) for (const i of [0, 1]) for (const ids of [[11, 21], [21, 11]]) for (const from of [0, 20, 60, 130]) {
    const { clock, all, type } = two();
    for (const d of all) d.field = FIELDS[cleared ? 2 : 0];
    let [a, b] = [all[i], all[1 - i]];
    const words = i ? [' loďka', ' zvon'] : [' zvon', ' loďka'];
    const write = () => {
      type(a, 0, words[0], 'řekou');
      type(b, from, words[1], 'řekou');
      clock.at((words[0].length - 1) * 150 + PUSH_MS + 10, () => a.close());
    };
    write();
    clock.run();
    // (As a window puts a record right: the two texts only, no versions named in the document.)
    const mine = `Ranní mlha leží nad řekou${words[0]}.`;
    const theirs = `Ranní mlha leží nad řekou${words[1]}.`;
    b.p.mergeConflicts = [...(b.p.mergeConflicts ?? []).map((c) => ({ id: c.id, state: 'gone' as const, res: { chosen: 'x' } })), { id: valueConflictId('value', b.field.place, mine, theirs), state: 'gone' as const, res: { chosen: 'x' } }] as never;
    b.changed();
    clock.run();
    if (cleared) b.put('');
    clock.run();
    b.put(NOTE);
    clock.run();
    b.close();
    [a, b] = [a.reopen(ids[0]), b.reopen(ids[1])];
    clock.run();
    if (a.text !== NOTE || b.text !== NOTE) continue;
    write();
    clock.at(from + (words[1].length - 1) * 150 + PUSH_MS + 20, () => b.close());
    clock.run();
    [a, b] = [a.reopen(ids[0] + 30), b.reopen(ids[1] + 30)];
    clock.run();
    const want = words.map((x) => x.trim());
    if (want.some((x) => !a.text.includes(x))) missing++;
    eq(`the same two texts once more (${cleared ? 'cleared between, ' : ''}the ${i + 1}. closes first, ${ids.join()}, ${from} ms): every word is there or told`, [a, b].map((d) => want.filter((x) => !texts(d).includes(x))), [[], []]);
    asked += a.answers.length + b.answers.length;
    eq('… and what was decided before is no answer to it', [...a.answers, ...b.answers].filter((x) => x), []);
  }
  eq('… asked in some of these', asked > 3 || asked, true);
  eq('… in some of these a word is only in a record', missing > 3 || missing, true);
}
// A word taken out, another one written there right before closing: the last text is there, what was before it is looked at too.
{
  const { clock, all, type } = two();
  type(all[0], 0, ' zvon', 'řekou');
  type(all[1], 3_000, '<<<<<', 'zvon', 100);
  clock.run();
  type(all[0], 100, ' pes', 'řekou', 10);
  clock.at(400, () => all[0].close());
  clock.run();
  const back = all[0].reopen(11);
  clock.run();
  eq('the last text is there, an earlier one is not: looked at, taken out knowingly – no record', [back.left.length, back.text, back.records(), back.told], [1, 'Ranní mlha leží nad řekou pes.', [], []]);
}
// A note written for long: thousands of versions, the user's word taken out since – they wrote most of it, or the other one after them.
for (const who of ['the user', 'the other one'] as const) {
  const { clock, all, type } = two();
  const [a, b] = all;
  const words = Array.from({ length: 700 }, (_, i) => ` slovo${i}`).join('');
  const long = (d: Device, start: string) => {
    for (let i = 1; i <= 5_000; i++) {
      d.p.research!.notes[0].text = `${start}${words.slice(0, i)}.`;
      d.push();
    }
  };
  if (who === 'the user') long(a, 'Ranní mlha leží nad řekou');
  type(a, 100, ' zvon', 'mlha');
  clock.at(1_100, () => a.close());
  clock.run();
  type(b, 3_000, '<<<<<', 'zvon', 100);
  clock.run();
  if (who === 'the other one') long(b, 'Ranní mlha leží nad řekou');
  clock.run();
  // (Something was decided about in this project.)
  b.p.mergeConflicts = [{ id: 'mcdecided', state: 'gone', res: { chosen: 'x' } }] as never;
  b.changed();
  clock.run();
  const t0 = cpuMs();
  const back = a.reopen(11);
  const t1 = cpuMs();
  clock.run();
  const ms = cpuMs() - t1;
  console.log(`TIME a note of 5000 versions of ${who} opened again: ${Math.round(t1 - t0)} ms, looked at: ${Math.round(ms)} ms`);
  eq(`a note of 5000 versions of ${who}: looked at in a moment`, [ms < 1_500 || ms, back.records(), back.text === b.text], [true, [], true]);
}
end();
