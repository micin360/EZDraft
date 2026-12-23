// Czech texts (#485): the counts in the find bar, the tasks tab, the canvas menu and ScriptNotes take the
// right form for 1, 2 and 5; a raw file system error is never shown in English; the dialog confirming
// access to a file names its type filter in Czech.
import './dom-setup';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { whereParts } = await import('../src/findbar');
const { tasksTabLabel } = await import('../src/workview');
const { cardsAcc, cardsDone, selectedText } = await import('../src/canvasview');
const { missingImagesText, statsText } = await import('../src/versionsview');
const { todayText } = await import('../src/progressview');
const { leftOut } = await import('../src/crashlog');
const { pluralForm } = await import('../src/workspacestatus');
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

eq('cards after a past verb: Přesunuta 1 / Přesunuty 4 / Uspořádáno 5', [cardsDone('Přesunut', 1), cardsDone('Přesunut', 4), cardsDone('Uspořádán', 5)], ['Přesunuta 1 kartička', 'Přesunuty 4 kartičky', 'Uspořádáno 5 kartiček']);
eq('only the form: 1 / 2 / 4 / 5 / 0', [1, 2, 4, 5, 0].map((n) => pluralForm(n, 'a', 'b', 'c')), ['a', 'b', 'b', 'c', 'c']);

// Versions, today's words, the error log.
eq('version stats: 1 scéna · 1 slovo / 2 scény · 2 slova / 5 scén · 1 234 slov', [statsText({ pages: 1, scenes: 1, words: 1 }), statsText({ pages: 2, scenes: 2, words: 2 }), statsText({ pages: 9, scenes: 5, words: 1234 }).replace(/\s/g, ' ')], ['1 str. · 1 scéna · 1 slovo', '2 str. · 2 scény · 2 slova', '9 str. · 5 scén · 1 234 slov']);
eq('missing images: 1 obrázek … není / 2 obrázky … nejsou / 5 obrázků … není', [1, 2, 5].map(missingImagesText), ['1 obrázek této verze už v zařízení není', '2 obrázky této verze už v zařízení nejsou', '5 obrázků této verze už v zařízení není']);
eq('words today: 1 slovo / 3 slova / 5 slov', [1, 3, 5].map(todayText), ['Dnes zatím napsáno v tomto zařízení: 1 slovo.', 'Dnes zatím napsáno v tomto zařízení: 3 slova.', 'Dnes zatím napsáno v tomto zařízení: 5 slov.']);
eq('error log left out: 1 / 2 / 5', [1, 2, 5].map((n) => leftOut(n).split(' – ')[0]), ['(další záznam vynechán', '(další 2 záznamy vynechány', '(dalších 5 záznamů vynecháno']);

// ScriptNotes (panel count and the team report).
eq('notes: 1 otevřená, 2 otevřené, 5 otevřených', [1, 2, 5].map(openNotes), ['1 otevřená', '2 otevřené', '5 otevřených']);

// The places use these forms (never the old fixed ones).
{
  const src = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
  const canvas = src('canvasview.ts');
  const board = src('beatboard.ts');
  eq('canvas menu: Uspořádat / Smazat via cardsAcc', [canvas.includes('`Uspořádat ${cardsAcc(ids.length)}`'), canvas.includes('`Smazat ${cardsAcc(ids.length)}`'), canvas.includes('this.say(selectedText(')], [true, true, true]);
  eq('canvas messages: moved, arranged, comments', [canvas.includes("cardsDone('Přesunut', ids.length)"), canvas.includes("cardsDone('Uspořádán', sel.length)"), canvas.includes("plural(b.comments.length, 'komentář', 'komentáře', 'komentářů')")], [true, true, true]);
  eq('board: several cards selected heading', board.includes("h('h3', '', cardsDone('Vybrán', n))"), true);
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
  eq('exports show errors through errText', ['main.ts', 'budgetview.ts', 'shotview.ts'].map((f) => src(f).includes('`Export se nezdařil.\\n${errText(e)}`') && !src(f).includes('`Export se nezdařil.\\n${e instanceof Error')), [true, true, true]);
}

// „Potvrďte přístup k souboru“: the type filter in Czech (Windows shows „All Files (*.*)“ without one).
{
  eq('the all-files filter: Czech name, every extension', ALL_FILES, { name: 'Všechny soubory', extensions: ['*'] });
  const main = readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8');
  eq('the access dialog passes it', main.includes("title: 'Potvrďte přístup k souboru', filters })") && main.includes('/Windows/.test(navigator.userAgent) ? [ALL_FILES] : undefined'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
