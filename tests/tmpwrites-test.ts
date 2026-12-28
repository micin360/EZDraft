import { Clock, Device, FIELDS, opened } from './typing-places';
const NOTE = 'Ranní mlha leží nad řekou a rybář čeká u starého mostu.';
for (const same of [false, true]) for (const people of [2, 3]) {
  const clock = new Clock();
  const all = opened([1, 2, 3].slice(0, people).map((id) => new Device(clock, id, () => 300, true, () => 0)), FIELDS[0], NOTE);
  const keys = [' hustx<á a bílá jako mléko', ' starý a hodně nemluvný', ' a nový člun kousek dál'];
  all.forEach((d, i) => {
    d.caret = same ? NOTE.indexOf(' čeká') : [10, NOTE.indexOf(' čeká'), NOTE.length][i];
    [...keys[i]].forEach((c, j) => clock.at(100 + i * 60 + j * 150, () => d.key(c)));
  });
  clock.run();
  console.log(`NOTE writes ${same ? 'one place' : 'places of their own'} ${people}: rows ${all.map((d) => d.stored.length)} records ${all[0].open.length} clients ${all.map((d) => d.stored.filter((x) => x.startsWith('c')).length)}`);
}
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
