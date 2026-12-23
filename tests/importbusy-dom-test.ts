// One script import at a time and its status line (#521): a second Ctrl+Shift+O during a long read says
// „Import scénáře už probíhá“ and opens no other file dialog (not after the read either); a drop or another
// import then is refused the same way; the gate is free again after an import ends or fails. While the file
// is read and recognised a status line says so (a PDF page by page) and it is gone before the preview opens.
import './dom-setup';
import { readFileSync } from 'node:fs';
import { IMPORT_BUSY, ImportGate, readingText, ReadingStatus } from '../src/importbusy';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---- the gate
{
  const said: string[] = [];
  const gate = new ImportGate((m) => said.push(m));
  let finish!: () => void;
  const reading = new Promise<void>((r) => (finish = r));
  let ran = 0;
  const first = gate.run(async () => {
    ran++;
    await reading;
  });
  await tick();
  eq('G1 an import runs: busy', gate.busy, true);

  // Ctrl+Shift+O again while the file is read: no dialog, the message.
  let dialogs = 0;
  let picked = 0;
  await gate.pick(
    async () => {
      dialogs++;
      return 'b.pdf';
    },
    () => picked++,
  );
  eq('G2 a second pick during the read opens no dialog', [dialogs, picked], [0, 0]);
  eq('G3 … and says the import is running', said, [IMPORT_BUSY]);
  eq('G4 the message', IMPORT_BUSY, 'Import scénáře už probíhá – počkejte, až se dokončí.');

  // A drop (or Otevřít… with a PDF) during the read: refused the same way.
  const second = await gate.run(async () => void ran++);
  eq('G5 a second import during the read does not run', [second, ran, said.length], [false, 1, 2]);

  finish();
  eq('G6 the first import ends', await first, true);
  eq('G7 free again', gate.busy, false);

  // After the read: the dialog opens and the picked file goes on.
  const got: string[] = [];
  await gate.pick(
    async () => {
      dialogs++;
      return 'c.pdf';
    },
    (p) => got.push(p),
  );
  eq('G8 a pick after the import opens the dialog and imports the file', [dialogs, got], [1, ['c.pdf']]);

  // Cancelled dialogs: nothing goes on.
  await gate.pick(async () => null, (p) => got.push(String(p)));
  await gate.pick(async () => undefined, (p) => got.push(String(p)));
  eq('G9 a cancelled dialog imports nothing', got, ['c.pdf']);

  // A failed import frees the gate too.
  let err = '';
  await gate.run(async () => Promise.reject(new Error('boom'))).catch((e: Error) => (err = e.message));
  eq('G10 a failed import: the error goes on, the gate is free', [err, gate.busy], ['boom', false]);
  eq('G11 nothing more was said', said.length, 2);

  // The gate is not held while a dialog is open (a browser may never say it was cancelled).
  let release!: (v: string | null) => void;
  const open = gate.pick(() => new Promise<string | null>((r) => (release = r)), () => undefined);
  await tick();
  eq('G12 not busy while the dialog is open', gate.busy, false);
  release(null);
  await open;
}

// ---- the status line
{
  eq('S1 reading the file', readingText('scénář.pdf', { step: 'file' }), 'Import „scénář.pdf“ – čtu soubor…');
  eq('S2 recognising it', readingText('a.fdx', { step: 'parse' }), 'Import „a.fdx“ – rozpoznávám scénář…');
  eq('S3 a PDF page by page', readingText('a.pdf', { step: 'pages', done: 12, all: 300 }), 'Import „a.pdf“ – čtu stranu 12 z 300…');

  const line = () => document.querySelectorAll<HTMLElement>('.import-reading');
  const st = new ReadingStatus('velký.pdf');
  eq('S4 nothing shown before the read starts', line().length, 0);
  st.set({ step: 'file' });
  eq('S5 one status line, announced politely', [line().length, line()[0].getAttribute('role'), line()[0].getAttribute('aria-live'), line()[0].textContent], [1, 'status', 'polite', 'Import „velký.pdf“ – čtu soubor…']);
  st.name = 'jiný.pdf';
  st.set({ step: 'pages', done: 1, all: 2 });
  eq('S6 the same line updated (another file name)', [line().length, line()[0].textContent], [1, 'Import „jiný.pdf“ – čtu stranu 1 z 2…']);
  st.done();
  eq('S7 gone when done', line().length, 0);
  st.done();
  eq('S8 done twice is harmless', line().length, 0);
}

// ---- the import command uses them (src/importcmd.ts pulls pdf.js in – read, not loaded)
{
  const src = readFileSync('src/importcmd.ts', 'utf8');
  const pick = src.slice(src.indexOf('async pick()'), src.indexOf('fromPath(path: string)'));
  eq('C1 both file dialogs of „Importovat scénář…“ open through the gate', (pick.match(/gate\.pick\(/g) ?? []).length, 2);
  eq('C2 nothing awaited (no dialog) before the gate is asked', pick.slice(0, pick.indexOf('gate.pick(')).includes('await'), false);
  eq('C3 every import runs through the gate', [(src.match(/gate\.run\(/g) ?? []).length, (src.match(/return once\(/g) ?? []).length], [1, 2]);
  eq('C4 the status line is gone before the preview opens', /parseImport\(src, 'auto', depsFor\(status\)\)\.finally\(\(\) => status\.done\(\)\)/.test(src), true);
  eq('C5 a PDF says its pages', /pdfPages\(bytes, status && \(\(done, all\) => status\.set\(\{ step: 'pages', done, all \}\)\)\)/.test(src), true);
  const pdf = readFileSync('src/pdfload.ts', 'utf8');
  eq('C6 pdf.js reading tells each page', /progress\?\.\(n, doc\.numPages\)/.test(pdf), true);
  const open = readFileSync('src/opening.ts', 'utf8');
  const read = open.slice(open.indexOf('async readImportPath('), open.indexOf('async loadContent('));
  eq('C7 the desktop read says when it starts (after the access check and the size)', read.indexOf('reading?.(baseName(path))') > read.indexOf('fileSize(path)') && read.indexOf('reading?.(') < read.indexOf('readFile(path)'), true);
  const css = readFileSync('src/styles/import.css', 'utf8');
  eq('C8 the status line is styled (fixed at the bottom)', /\.import-reading \{[^}]*position: fixed;/.test(css), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
