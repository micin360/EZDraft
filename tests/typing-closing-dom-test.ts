// Whoever closes the window right after the last letter (#809): what is not in the text is in the records – at the latest
// once the project is open again. See `typing-closing.ts`.
import { one, type How } from './typing-closing';
import { Clock, Device, end, eq, FIELDS, opened, PUSH_MS } from './typing-places';

const runs = (how: How, list: readonly number[], name: string) => {
  const bad = { lost: [] as string[], differ: [] as string[], again: [] as string[] };
  let records = 0;
  for (const k of list) {
    const r = one(k, how);
    records += r.records;
    if (r.lost.length) bad.lost.push(`${r.lost.join()} ${r.say}`);
    if (r.differ) bad.differ.push(r.say);
    if (r.again.length) bad.again.push(`${r.again.join()} ${r.say}`);
  }
  eq(`${name}: words nowhere, devices that differ, something new when opened once more`, bad, { lost: [], differ: [], again: [] });
  eq(`… and few records (${records} in ${list.length} runs)`, records <= 5 * list.length || records, true);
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
end();
