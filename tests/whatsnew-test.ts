// „Co je nového“ (D-184, issue #362): version order, which notes show at a start (never at the very first
// start, nor going back, nor turned off), the notes of this build and the version kept equal everywhere.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_VERSION, RELEASES, type Release } from '../src/releasenotes';
import { compareVersions, czechDate, parseVersion, releasesSince, startNotes } from '../src/whatsnew';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8');

// ---- versions
eq('parsed: core and pre-release', [parseVersion('1.2.3'), parseVersion(' 0.10.0-beta.2 ')], [{ core: [1, 2, 3], pre: '' }, { core: [0, 10, 0], pre: 'beta.2' }]);
eq('not versions', ['1.2', 'v1.2.3', '1.2.3.4', '', 'a.b.c', '1.2.3-'].map(parseVersion), [null, null, null, null, null, null]);
const sign = (a: string, b: string) => Math.sign(compareVersions(a, b) ?? NaN);
eq('numbers, not text (0.10 after 0.9)', [sign('0.10.0', '0.9.9'), sign('1.0.0', '1.0.0'), sign('1.0.1', '1.1.0')], [1, 0, -1]);
eq('a pre-release before its release; pre-releases in order', [sign('1.0.0-beta', '1.0.0'), sign('1.0.0-beta.2', '1.0.0-beta.10'), sign('1.0.0-alpha', '1.0.0-beta'), sign('1.0.0-beta', '1.0.0-beta.1'), sign('1.0.0-1', '1.0.0-a')], [-1, -1, -1, -1, -1]);
eq('anything else: no order', [compareVersions('x', '1.0.0'), compareVersions('1.0.0', '')], [null, null]);

// ---- which notes
const R = (version: string): Release => ({ version, date: '2026-12-22', items: [`v ${version}`] });
const list = [R('1.3.0'), R('1.2.0'), R('1.1.0'), R('1.0.0')];
eq('the versions after the one seen up to this one, newest first', releasesSince(list, '1.0.0', '1.2.0').map((r) => r.version), ['1.2.0', '1.1.0']);
eq('the order of the list does not matter', releasesSince([...list].reverse(), '1.0.0', '1.3.0').map((r) => r.version), ['1.3.0', '1.2.0', '1.1.0']);
eq('after an update: shown and remembered', startNotes(list, '1.2.0', '1.1.0', 'on'), { notes: [R('1.2.0')], remember: true });
eq('the same version: nothing, nothing to remember', startNotes(list, '1.2.0', '1.2.0', 'on'), { notes: [], remember: false });
eq('the very first start on the device: nothing shown, remembered', startNotes(list, '1.2.0', '', 'on'), { notes: [], remember: true });
eq('back to an older version: nothing shown, remembered', startNotes(list, '1.1.0', '1.2.0', 'on'), { notes: [], remember: true });
eq('an unreadable value: nothing shown, remembered', startNotes(list, '1.2.0', 'garbage', 'on'), { notes: [], remember: true });
eq('turned off: nothing shown, remembered (turned on later, only newer versions show)', startNotes(list, '1.2.0', '1.0.0', 'off'), { notes: [], remember: true });
eq('an update with no notes of its own (skipped versions only)', startNotes([R('1.0.0')], '1.0.1', '1.0.0', 'on'), { notes: [], remember: true });
eq('Czech date', [czechDate('2026-01-05'), czechDate('jindy')], ['5. 1. 2026', 'jindy']);

// ---- this build's notes
eq('this build is the first (newest) entry', APP_VERSION, RELEASES[0].version);
eq('every entry: a version, a date, some items', RELEASES.every((r) => parseVersion(r.version) !== null && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.items.length > 0 && r.items.every((i) => i.trim().length > 0)), true);
eq('newest first, each version once', RELEASES.every((r, i) => i === 0 || (compareVersions(RELEASES[i - 1].version, r.version) ?? 0) > 0), true);
const pkg = JSON.parse(read('package.json')) as { version: string };
const conf = JSON.parse(read('src-tauri', 'tauri.conf.json')) as { version: string };
const cargo = /^version = "([^"]+)"/m.exec(read('src-tauri', 'Cargo.toml'))?.[1];
eq('one version everywhere: notes, package.json, tauri.conf.json, Cargo.toml', [pkg.version, conf.version, cargo], [APP_VERSION, APP_VERSION, APP_VERSION]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
