// Czech texts (#485): the counts in the find bar, the tasks tab, the canvas menu and ScriptNotes take the
// right form for 1, 2 and 5; a raw file system error is never shown in English; the dialog confirming
// access to a file names its type filter in Czech.
import './dom-setup';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { whereParts } = await import('../src/findbar');
const { tasksTabLabel } = await import('../src/workview');
const { cardsAcc, selectedText } = await import('../src/canvasview');
const { openNotes } = await import('../src/report');
const { ALL_FILES, errText, fsErrorText } = await import('../src/local/access');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const types = (n: number) => Array.from({ length: n }, () => 'action' as const);

// The find bar's „Kde hledat“ button.
eq(
  'find bar: 1 typ, 2 typy, 5 typů, 8 typů (+ Synopse)',
  [1, 2, 5, 8].map((n) => whereParts({ script: true, synopsis: n === 8, types: types(n) }).join(' + ')),
  ['1 typ', '2 typy', '5 typů', '8 typů + Synopse'],
);
eq('find bar: all types = Scénář, synopses alone', [whereParts({ script: true, synopsis: true, types: [] }), whereParts({ script: false, synopsis: true, types: types(3) })], [['Scénář', 'Synopse'], ['Synopse']]);

// Úkoly a stavy.
eq('tasks tab: 1 otevřený, 2 otevřené, 5 otevřených, 0 otevřených', [1, 2, 5, 0].map(tasksTabLabel), ['Úkoly (1 otevřený)', 'Úkoly (2 otevřené)', 'Úkoly (5 otevřených)', 'Úkoly (0 otevřených)']);

// Beat Board: the canvas menu (Smazat / Uspořádat N …) and the lasso's message.
eq('cards after a verb: 1 kartičku, 2 kartičky, 4 kartičky, 5 kartiček', [1, 2, 4, 5].map(cardsAcc), ['1 kartičku', '2 kartičky', '4 kartičky', '5 kartiček']);
eq('lasso: Vybrána 1 kartička / Vybrány 2 kartičky / Vybráno 5 kartiček / 0 kartiček', [1, 2, 5, 0].map(selectedText), ['Vybrána 1 kartička.', 'Vybrány 2 kartičky.', 'Vybráno 5 kartiček.', 'Vybráno 0 kartiček.']);

// ScriptNotes (panel count and the team report).
eq('notes: 1 otevřená, 2 otevřené, 5 otevřených', [1, 2, 5].map(openNotes), ['1 otevřená', '2 otevřené', '5 otevřených']);

// The places use these forms (never the old fixed ones).
{
  const src = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
  const canvas = src('canvasview.ts');
  const board = src('beatboard.ts');
  eq('canvas menu: Uspořádat / Smazat via cardsAcc', [canvas.includes('`Uspořádat ${cardsAcc(ids.length)}`'), canvas.includes('`Smazat ${cardsAcc(ids.length)}`'), canvas.includes('this.say(selectedText(')], [true, true, true]);
  eq('board menu: Smazat via cardsAcc; acts counted', [board.includes('`Smazat ${cardsAcc(ids.length)}`'), board.includes("plural(x.acts.length, 'akt', 'akty', 'aktů')")], [true, true]);
  eq('find bar and tasks tab use the forms', [src('findbar.ts').includes('const parts = whereParts(this.opts);'), src('workview.ts').includes("tabBtn('tasks', tasksTabLabel(")], [true, true]);
  const notes = src('scriptnotes.ts');
  eq('ScriptNotes: count and tag deletion', [notes.includes('`${openNotes(open)} / ${p.notes.length}`'), notes.includes("plural(count, 'poznámku', 'poznámky', 'poznámek')"), src('report.ts').includes('(${openNotes(open)} z ${notes.length})')], [true, true, true]);
}

// A raw file system error: a Czech reason, never the English text with the path.
{
  const raw = (code: number) => `failed to open file at path: C:\\Users\\x\\Documents\\nic.json with error: Systém nemůže nalézt uvedený soubor. (os error ${code})`;
  eq('fs error: missing file / folder', [fsErrorText(raw(2)), fsErrorText(new Error(raw(3)))], ['soubor nebo složka neexistuje', 'soubor nebo složka neexistuje']);
  eq('fs error: denied, in use, disk full, other', [5, 32, 112, 87].map((c) => fsErrorText(raw(c))), ['přístup k souboru byl odepřen', 'soubor právě používá jiný program', 'na disku není dost místa', 'chyba při práci se souborem']);
  eq('fs error: the plugin text without a code, a bare io error', [fsErrorText('failed to read file as text at path: /x with error: stream did not contain valid UTF-8'), fsErrorText('Access is denied. (os error 5)')], ['chyba při práci se souborem', 'přístup k souboru byl odepřen']);
  eq('not a fs error: left as it is (Czech reasons of the app, the access refusal)', [fsErrorText('neplatný název souboru'), fsErrorText(new Error('Soubor není projekt.')), fsErrorText('forbidden path: C:/x'), fsErrorText(undefined)], [null, null, null, null]);
  const warn = console.warn;
  const logged: unknown[] = [];
  console.warn = (...a: unknown[]) => void logged.push(a);
  try {
    eq('errText: the Czech reason shown, the raw text only in the console', [errText(new Error(raw(2))), logged.length, errText(new Error('Soubor není projekt.')), errText('text'), logged.length], ['soubor nebo složka neexistuje', 1, 'Soubor není projekt.', 'text', 1]);
  } finally {
    console.warn = warn;
  }
  const src = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
  eq('main, store and hub show errors through errText', ['main.ts', 'store.ts', 'hub.ts'].map((f) => src(f).includes('const errMsg = errText;')), [true, true, true]);
}

// „Potvrďte přístup k souboru“: the type filter in Czech (Windows shows „All Files (*.*)“ without one).
{
  eq('the all-files filter: Czech name, every extension', ALL_FILES, { name: 'Všechny soubory', extensions: ['*'] });
  const main = readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8');
  eq('the access dialog passes it', main.includes("title: 'Potvrďte přístup k souboru', filters })") && main.includes('/Windows/.test(navigator.userAgent) ? [ALL_FILES] : undefined'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
