// Projects found saved by a newer EZDraft, remembered on the device for the start page (#144, D-099).
import './offline-setup';
import { APP_LEVEL } from '../src/caps';
import { forgetNewer, localKeyOfPath, NEWER_SEEN_MAX, newerKeys, noteOpened, rememberNewer } from '../src/newerseen';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const KEY = 'aidraft.newerSeen';
const keys = () => [...newerKeys()].sort();

eq('nothing remembered: no marks', keys(), []);
rememberNewer('drive:a', APP_LEVEL + 1, 1);
rememberNewer('local:C:\\P/x.aidraft.json', APP_LEVEL + 3, 2);
eq('remembered: marked', keys(), ['drive:a', 'local:C:\\P/x.aidraft.json']);
rememberNewer('drive:b', APP_LEVEL, 3);
eq('a level this app may write: never stored', localStorage.getItem(KEY)!.includes('drive:b'), false);
// Found again without its exact level: the known higher level stays.
rememberNewer('local:C:\\P/x.aidraft.json', APP_LEVEL + 1, 4);
eq('a known higher level kept', (JSON.parse(localStorage.getItem(KEY)!) as { k: string; rw: number }[]).find((e) => e.k === 'local:C:\\P/x.aidraft.json')?.rw, APP_LEVEL + 3);
forgetNewer('drive:a');
eq('opened without the lock: the mark goes', keys(), ['local:C:\\P/x.aidraft.json']);
forgetNewer('drive:never');
eq('forgetting an unknown one changes nothing', keys(), ['local:C:\\P/x.aidraft.json']);
// This app updated to the level found: no mark (written by hand as if an older level had stored it).
localStorage.setItem(KEY, JSON.stringify([{ k: 'drive:old', rw: APP_LEVEL, at: 1 }, { k: 'drive:new', rw: APP_LEVEL + 1, at: 2 }]));
eq('a mark at or below this app\'s level shows nothing', keys(), ['drive:new']);
// At most NEWER_SEEN_MAX: the oldest dropped.
localStorage.removeItem(KEY);
for (let i = 0; i < NEWER_SEEN_MAX + 5; i++) rememberNewer(`drive:${i}`, APP_LEVEL + 1, i);
const ks = newerKeys();
eq('at most 50, the oldest dropped', [ks.size, ks.has('drive:0'), ks.has('drive:4'), ks.has('drive:5'), ks.has(`drive:${NEWER_SEEN_MAX + 4}`)], [NEWER_SEEN_MAX, false, false, true, true]);
// Damaged storage: nothing marked, nothing thrown; written again cleanly.
for (const bad of ['{', 'null', '{"k":1}', '[1,{"k":"drive:z"},{"k":"drive:y","rw":"3","at":1}]']) {
  localStorage.setItem(KEY, bad);
  eq(`damaged (${bad}): no marks`, keys(), []);
}
rememberNewer('drive:z', APP_LEVEL + 1, 9);
eq('written again over damaged data', keys(), ['drive:z']);
forgetNewer('drive:z');
eq('the last one forgotten: the key removed', localStorage.getItem(KEY), null);
// The key of a file path, as the store makes it from its folder and name.
eq('path -> location key', [localKeyOfPath('C:\\Users\\a\\Hra.aidraft.json'), localKeyOfPath('/home/a/Hra.aidraft.json')], ['local:C:\\Users\\a/Hra.aidraft.json', 'local:/home/a/Hra.aidraft.json']);
// A file in a root: its folder keeps the separator, as `dirname` gives it.
eq('path in a root -> location key', [localKeyOfPath('C:\\Hra.aidraft.json'), localKeyOfPath('/Hra.aidraft.json')], ['local:C:\\/Hra.aidraft.json', 'local://Hra.aidraft.json']);
// What a loaded project does to the mark.
localStorage.removeItem(KEY);
noteOpened('drive:o', 'opened', APP_LEVEL + 2);
eq('opened read-only: marked', keys(), ['drive:o']);
noteOpened('drive:o', 'found', APP_LEVEL + 1);
eq('only found (own work shown): the mark stays as the store set it', keys(), ['drive:o']);
noteOpened(null, null, 1);
eq('no location: nothing', keys(), ['drive:o']);
noteOpened('drive:o', null, 1);
eq('opened writable: the mark goes', keys(), []);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
