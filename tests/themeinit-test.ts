// The theme before the first paint (#85, D-089): the inline script in index.html sets the same data-theme as
// themeAttr(getSetting('theme')) would, for every stored value – no flash of the system theme.
import './offline-setup';
import { readProjectFile } from './css-util';
import { themeAttr } from '../src/theme';
import { getSetting, storageChanged } from '../src/settings';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const html = readProjectFile('index.html');
const head = html.slice(0, html.indexOf('</head>'));
const scripts = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
eq('one inline script in <head>', scripts.length, 1);
eq('it comes before any stylesheet or module', head.indexOf('<script>') < Math.min(...['<link', 'type="module"'].map((x) => (head.includes(x) ? head.indexOf(x) : Infinity))), true);
const code = scripts[0] ?? '';
eq('it reads the device setting key', code.includes(`'aidraft.theme'`), true);

/** Runs the inline script against a fake page; returns the data-theme it set (null = none). */
function run(stored: string | null, throws = false): string | null {
  let attr: string | null = null;
  const storage = { getItem: () => { if (throws) throw new Error('blocked'); return stored; } };
  const doc = { documentElement: { setAttribute: (n: string, v: string) => { if (n === 'data-theme') attr = v; } } };
  new Function('localStorage', 'document', code)(storage, doc);
  return attr;
}

for (const v of ['light', 'dark', 'system', 'x', '', null]) {
  try {
    if (v === null) localStorage.removeItem('aidraft.theme');
    else localStorage.setItem('aidraft.theme', v);
  } catch {
    /* ignore */
  }
  storageChanged('aidraft.theme'); // as another window would: the settings cache reads it again
  eq(`stored ${JSON.stringify(v)}: same as the app`, run(v), themeAttr(getSetting('theme')));
}
eq('blocked storage: no attribute, no error', run(null, true), null);
try {
  localStorage.removeItem('aidraft.theme');
} catch {
  /* ignore */
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
