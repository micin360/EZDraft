// #645: exact words of the messages – edits waiting for another project, no connection in Czech wherever an error is
// shown, the window that handed editing over.
import './offline-setup';
import { readProjectFile, readStyle, stripComments } from './css-util';
import { canRetry, downText, takenText, waitingText } from '../src/statuswords';
import type { WaitWhy } from '../src/local/syncqueue';
import { fromDrive, inBrackets, netErrText, webErrText } from '../src/neterror';
import { errText } from '../src/local/access';
import { isNetworkError } from '../src/local/connectivity';
import { firestoreErrText } from '../src/cloud/firestoreerrors';
import { authErrorText } from '../src/cloud/autherrors';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { unsavedSwitchQuestion } = await import('../src/opening');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- 0. a refused delivery: „Zkusit znovu“, or the Hub (a damaged file has no code) (#693)
eq('refused: tried again by a button once there is room or the file is fixed', ['device-full', 'drive-full', 'drive-gone', 'drive-large', ''].map(canRetry), [true, true, true, true, false]);

// ---- 0b. its buttons are never cut (#706): everything else in the bar gives way. (Measured in a browser: the PR.)
{
  const css = stripComments(['layout.css', 'cloud.css', 'narrow.css'].map(readStyle).join('\n'));
  const rule = (sel: string) => {
    const at = css.indexOf(`\n${sel} {`);
    return at < 0 ? '' : css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\s+/g, ' ').trim();
  };
  eq('#706 the buttons keep their size …', [rule('.sync-refused .sync-fix'), rule('.sync-refused #sync-status:not([hidden])'), rule('.sync-refused .bar-start > .btn')], ['flex: none;', 'display: contents;', 'flex: none;']);
  const cut = 'min-width: 0; overflow: hidden; text-overflow: ellipsis;';
  eq('#706 … only the words and the reason are cut, the reason has only the room left', [rule('.sync-refused .sync-text'), rule('.sync-refused .sync-why')], [`flex: 0 2 auto; ${cut}`, `flex: 1 1 0; width: 0; ${cut}`]);
  eq('#706 the workspaces show icons meanwhile', rule(".sync-refused .ws-switch .btn:not([aria-pressed='true'])"), 'padding: 0; min-width: var(--ctl-h);');
  const main = readProjectFile('src/main.ts');
  eq('#706 the bar is told, the words are a part of their own', [main.includes("$('#global-bar').classList.toggle('sync-refused', !!refused);"), main.includes("said.className = 'sync-text';")], [true, true]);
}
// What the windows tell each other (#706): sent -> the others count again and read the backups
{
  const main = readProjectFile('src/main.ts');
  eq('#706 main.ts: the news of the windows goes both ways', [/projectLocks\.setNews\(\(what\) => \{\n(?: {2}if \(takeTrashNews\(what\)\) return;\n)? {2}if \(what === 'backup'\) return hub\.backupsChanged\(\);\n {2}syncQueue\.recount\(what\);\n {2}if \(what\.startsWith\('drive-save:'\)\) hub\.backupsChanged\(\);/.test(main), /syncQueue\.onSent = \(kind, key\) => \{\n {2}projectLocks\.news\(`\$\{kind\}:\$\{key\}`\);\n {2}if \(kind !== 'drive-save'\) return;\n[^\n]*\n {2}void backups\.noteSent\(key\)\.finally\(\(\) => hub\.backupsChanged\(\)\);/.test(main), main.includes("changed: () => projectLocks.news('backup'),"), main.includes('inFile: driveHas,'), main.split('syncQueue.recount();').length - 1], [true, true, true, true, 2]);
}

eq('#706 „Obnovit“ takes the backup as the user saw it', readProjectFile('src/opening.ts').includes('(await this.h.backups.list(false)).find((b) => b.id === id)'), true);

// ---- 1. edits waiting
const at = (key: string, title: string | null = null, why: WaitWhy = 'project', n = 1) => ({ kind: 'yjs' as const, key, title, why, n });
const say = (waiting: number, waitingFor: ReturnType<typeof at>[], open: (string | null | undefined)[] = ['here', undefined, null], editable = false) => waitingText({ waiting, waitingFor }, open, editable);
eq('this project: the verbs by the count', [say(1, [at('here', 'Film')]), say(3, [at('here')]), say(5, [at('here')])], [
  '⏸ 1 změna čeká – odešle se, až bude projekt otevřený s právem úprav',
  '⏸ 3 změny čekají – odešlou se, až bude projekt otevřený s právem úprav',
  '⏸ 5 změn čeká – odešle se, až bude projekt otevřený s právem úprav',
]);
eq('not known which: nothing claimed', [say(1, []), say(3, [])], ['⏸ 1 změna čeká na odeslání', '⏸ 3 změny čekají na odeslání']);
eq('another project, named', [say(1, [at('a', 'Film')]), say(3, [at('a', 'Film')]), say(5, [at('a', 'Film')])], [
  '⏸ 1 změna v jiném projektu „Film“ čeká – odešle se, až ho otevřete s právem úprav',
  '⏸ 3 změny v jiném projektu „Film“ čekají – odešlou se, až ho otevřete s právem úprav',
  '⏸ 5 změn v jiném projektu „Film“ čeká – odešle se, až ho otevřete s právem úprav',
]);
eq('another one without a name', [say(1, [at('a')]), say(1, [at('a', ' \u200b\n ')])], Array(2).fill('⏸ 1 změna v jiném projektu čeká – odešle se, až ho otevřete s právem úprav'));
eq('a long name of more lines: one line, cut', say(1, [at('a', `A\n${'b'.repeat(60)}`)]), `⏸ 1 změna v jiném projektu „A ${'b'.repeat(38)}…“ čeká – odešle se, až ho otevřete s právem úprav`);
eq('a name of just the length: whole', say(1, [at('a', 'c'.repeat(40))]).includes(`„${'c'.repeat(40)}“`), true);
eq('more other projects', say(3, [at('a', 'Film'), at('b')]), '⏸ 3 změny v jiných projektech čekají – odešlou se, až je otevřete s právem úprav');
eq('this one and another', say(2, [at('here'), at('b', 'Film')]), '⏸ 2 změny čekají v tomto a v jiném projektu – odešlou se, až je otevřete s právem úprav');
// #682: a colleague's project being opened (after the page was loaded again): not „another one“, though nothing says yet it is the open one
{
  const c = (waitingFor: ReturnType<typeof at>[], connecting: string | null, open: string[] = []) => waitingText({ waiting: waitingFor.length, waitingFor }, open, false, connecting);
  eq('#682 the one being opened', c([at('a', 'Film')], 'a'), '⏸ 1 změna čeká – odešle se, až se sdílený projekt připojí');
  eq('#682 another one is being opened, or none', [c([at('a', 'Film')], 'b'), c([at('a', 'Film')], null)], Array(2).fill('⏸ 1 změna v jiném projektu „Film“ čeká – odešle se, až ho otevřete s právem úprav'));
}
// #682: which service doesn't answer and what waits for it
{
  const d = (down: ('drive' | 'firebase')[], drive: number, firebase: number, versions = 0) => downText({ down, pending: drive + firebase, pendingOf: { drive, firebase }, versions });
  eq('#682 both answer: nothing', d([], 1, 1, 1), '');
  eq('#682 none answers: offline, everything waits', [d(['drive', 'firebase'], 1, 1), d(['drive', 'firebase'], 1, 4), d(['drive', 'firebase'], 0, 0, 1), d(['drive', 'firebase'], 0, 0)], [
    '⏸ Offline · 2 změny čekají na odeslání',
    '⏸ Offline · 5 změn čeká na odeslání',
    '⏸ Offline · 1 verze čeká na uložení na Google Disk',
    '⏸ Offline – pracujete lokálně',
  ]);
  eq('#682 only Drive: its own changes, else its versions', [d(['drive'], 1, 7), d(['drive'], 0, 7, 3), d(['drive'], 0, 7)], ['⏸ Google Disk neodpovídá · 1 změna čeká na odeslání', '⏸ Google Disk neodpovídá · 3 verze čekají na uložení', '⏸ Google Disk neodpovídá']);
  eq('#682 only the sharing: its own changes, never Drive’s', [d(['firebase'], 7, 5), d(['firebase'], 7, 0, 2)], ['⏸ Živé sdílení neodpovídá · 5 změn čeká na odeslání', '⏸ Živé sdílení neodpovídá']);
}
// #672: what they wait for – the sentence about opening only where the project is not open with the right to edit
{
  const here = (why: WaitWhy, n = 1) => say(n, [at('here', 'Film', why)], undefined, true);
  eq('#672 the project open with the right to edit: what it really waits for', (['merge', 'soon', 'opening', 'window', 'device', 'update', 'account', 'project'] as const).map((w) => here(w)), [
    '⏸ 1 změna čeká – slučují se změny z jiného zařízení, odešle se za chvíli',
    '⏸ 1 změna čeká – odešle se za chvíli',
    '⏸ 1 změna čeká – odešle se, až se projekt otevře',
    '⏸ 1 změna čeká – odešle ji okno, ve kterém se projekt upravuje',
    '⏸ 1 změna čeká – odešle se, až půjde číst úložiště v zařízení',
    '⏸ 1 změna čeká – odešle se, až aktualizujete EZDraft',
    '⏸ 1 změna čeká – odešle se, až se přihlásí účet, kterému patří',
    '⏸ 1 změna čeká – odešle se, až se sdílený projekt připojí',
  ]);
  eq('#672 … the verbs by the count', [here('merge', 3), here('window', 3), here('window', 5)], [
    '⏸ 3 změny čekají – slučují se změny z jiného zařízení, odešlou se za chvíli',
    '⏸ 3 změny čekají – odešle je okno, ve kterém se projekt upravuje',
    '⏸ 5 změn čeká – odešle je okno, ve kterém se projekt upravuje',
  ]);
  eq('#672 another project', [say(1, [at('a', 'Film', 'window')], undefined, true), say(1, [at('a', 'Film')], undefined, true), say(2, [at('a', 'Film', 'window'), at('b', null, 'window')]), say(2, [at('a', 'Film', 'opening'), at('b', null, 'opening')])], [
    '⏸ 1 změna v jiném projektu „Film“ čeká – odešle ji okno, ve kterém se projekt upravuje',
    '⏸ 1 změna v jiném projektu „Film“ čeká – odešle se, až ho otevřete s právem úprav',
    '⏸ 2 změny v jiných projektech čekají – odešlou je okna, ve kterých se projekty upravují',
    '⏸ 2 změny v jiných projektech čekají – odešlou se, až se projekty otevřou',
  ]);
  eq('#672 more reasons: only what the user can do something about, with its own count', [say(3, [at('here', null, 'merge'), at('a', 'Film', 'project', 2)], undefined, true), say(2, [at('here'), at('a', 'Film')], undefined, true), say(2, [at('here', null, 'soon'), at('a', 'Film', 'merge')], undefined, true)], [
    '⏸ 2 změny v jiném projektu „Film“ čekají – odešlou se, až ho otevřete s právem úprav (celkem čekají 3)',
    '⏸ 1 změna v jiném projektu „Film“ čeká – odešle se, až ho otevřete s právem úprav (celkem čekají 2)',
    '⏸ 1 změna v jiném projektu „Film“ čeká – slučují se změny z jiného zařízení, odešle se za chvíli (celkem čekají 2)',
  ]);
}

// ---- 2. no connection
const SERVER = 'Nepodařilo se spojit se serverem. Zkontrolujte připojení k internetu a zkuste to znovu.';
const DRIVE = 'Nepodařilo se spojit s Google Diskem. Zkontrolujte připojení k internetu a zkuste to znovu.';
for (const m of [
  'Failed to fetch',
  'Failed to fetch (www.example.com)',
  'NetworkError when attempting to fetch resource.',
  'NetworkError when attempting to fetch resource',
  'Load failed',
  'Load failed (www.example.com)',
  'The network connection was lost.',
  'The Internet connection appears to be offline.',
  'The request timed out.',
  'A server with the specified hostname could not be found.',
  'Could not connect to the server.',
  'error sending request for url (https://www.example.com/x)',
  'network error',
  'Error in input stream',
  'Error in body stream',
  'Firebase: Error (auth/network-request-failed).',
  'Firebase: A network AuthError (such as timeout, interrupted connection or unreachable host) has occurred. (auth/network-request-failed).',
]) {
  const e = new TypeError(m);
  eq(`no connection in Czech: ${m}`, [errText(e), errText(m), firestoreErrText(e), authErrorText(e), webErrText(e)], Array(5).fill(SERVER));
}
{
  const e = new TypeError('Failed to fetch');
  eq('a request to Google Drive: the same error, its words name Drive', [fromDrive(e) === e, errText(e), firestoreErrText(e), e.message, isNetworkError(e)], [true, DRIVE, DRIVE, 'Failed to fetch', true]);
  eq('… told by the address too, a file’s and an upload’s', ['drive/v3/files/x', 'upload/drive/v3/files'].map((p) => netErrText(`error sending request for url (https://www.googleapis.com/${p})`)), [DRIVE, DRIVE]);
  const lost = ['error decoding response body', 'error sending request'].map((m) => [m, fromDrive(m)] as const);
  eq('the desktop app throws a bare text: an error with the same one, about Google Drive', lost.map(([m, x]) => [x instanceof Error && x.message === m, errText(x), isNetworkError(x) === isNetworkError(m)]), Array(2).fill([true, DRIVE, true]));
  eq('… of the updates it may be an answer that is no JSON: shown as it is', errText('error decoding response body'), 'error decoding response body');
  eq('a reason in brackets', [inBrackets(DRIVE).endsWith('zkuste to znovu'), inBrackets('bez tečky')], [true, 'bez tečky']);
  eq('not an object: given back', [fromDrive('x'), fromDrive(null), fromDrive(undefined)], ['x', null, undefined]);
}
eq('another error stays as it is', ['Google Disk: 403', 'Něco jiného', 'It Failed to fetch', 'Failed to fetch the list of files'].map((m) => [errText(new Error(m)), netErrText(new Error(m))]), [
  ['Google Disk: 403', null],
  ['Něco jiného', null],
  ['It Failed to fetch', null],
  ['Failed to fetch the list of files', null],
]);
eq('no error at all', [netErrText(null), netErrText({}), netErrText('')], [null, null, null]);
eq('a part of the app not downloaded: its own words', errText(new TypeError('Failed to fetch dynamically imported module: https://x.example/a.js')).startsWith('Tuhle část aplikace se nepodařilo stáhnout.'), true);

{
  const e = Object.assign(new Error('Firebase: Error (auth/network-request-failed).'), { code: 'auth/network-request-failed' });
  eq('the sign-in without a connection', [firestoreErrText(e), errText(e)], [SERVER, SERVER]);
  eq('… another failure of it is not one', netErrText(new Error('Firebase: Error (auth/internal-error).')), null);
}
eq('a question with a reason that is a sentence: one full stop', unsavedSwitchQuestion(SERVER), `Poslední změny se nepodařilo uložit (${SERVER.slice(0, -1)}). Pokud jiný projekt otevřete, mohou se ztratit – doporučujeme nejdřív Soubor → Uložit jako. Přesto pokračovat?`);

// ---- 3. editing taken over
const OLD = 'Tady projekt můžete jen číst; text nemusí být aktuální.';
eq('the window that handed editing over: every wording says the text may be old', [takenText('handed', 'none', false), takenText('lost', 'none', false), takenText('lost', 'copy', true), takenText('lost', 'copy', false), takenText('lost', 'failed', false)], [
  `Úpravy převzalo jiné okno. Vaše poslední změny jsou uložené. ${OLD}`,
  `Úpravy převzalo jiné okno. ${OLD}`,
  `Úpravy převzalo jiné okno. Vaše neuložené změny jsou uložené jako samostatný projekt (Dokumenty › AIDraft). ${OLD}`,
  `Úpravy převzalo jiné okno. Vaše neuložené změny jsou v Projektech mezi kopiemi z konfliktů. ${OLD}`,
  `Úpravy převzalo jiné okno. Vaše neuložené změny se nepodařilo uložit jako kopii – uložte je přes Soubor → Uložit jako. ${OLD}`,
]);

// ---- the app (main.ts can't be loaded in Node)
{
  eq('a reason inside a question or a sentence', [readProjectFile('src/seasonview.ts').includes('teď nejde přečíst:\\n${known.error}\\n\\nVytvořit nový soubor?'), readProjectFile('src/branchview.ts').includes('nepodařilo uložit (${inBrackets(errText(e))})`')], [true, true]);
  const main = readProjectFile('src/main.ts');
  eq('main.ts: the banner and the status bar say these', [/store\.lockNote === 'handed' \|\| store\.lockNote === 'lost'\n\s*\? takenText\(store\.lockNote, store\.lostCopy, isTauri\(\)\)/.test(main), /: s\.waiting\n[^\n]*\n\s*waitingText\(s, \[cloud\.info\?\.pid, state\.project\.share\?\.pid, store\.loc\.kind === 'drive' \? store\.loc\.fileId : null\], !isReadOnly\(\), cloud\.connectingPid\)/.test(main)], [true, true]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
