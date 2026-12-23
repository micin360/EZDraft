// One script import at a time and its status line (#521): a second Ctrl+Shift+O during a long read says
// „Import scénáře už probíhá“ and opens no other file dialog (not after the read either); a drop or another
// import then is refused the same way; the gate is free again after an import ends or fails. While the file
// is read and recognised a status line says so (a PDF page by page) and it is gone before the preview opens,
// after an error, and stays gone when a given-up read still tells a page.
import './dom-setup';
import { readFileSync } from 'node:fs';
import { IMPORT_BUSY, ImportGate, pageCount, readingText, ReadingStatus, recognise } from '../src/importbusy';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
const lines = () => [...document.querySelectorAll<HTMLElement>('.import-reading')];
const shown = () => lines().map((l) => l.textContent);

// ---- the gate
{
  const said: string[] = [];
  const gate = new ImportGate((m) => said.push(m));
  let finish!: () => void;
  const reading = new Promise<void>((r) => (finish = r));
  let ran = 0;
  const first = gate.run('a.pdf', async (st) => {
    ran++;
    st.set({ step: 'file' });
    await reading;
  });
  await tick();
  eq('G1 an import runs: busy, its status line shown', [gate.busy, lines().length], [true, 1]);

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

  // A drop (or Otevřít… with a PDF) during the read: refused the same way, no second status line.
  const second = await gate.run('c.pdf', async (st) => {
    ran++;
    st.set({ step: 'file' });
  });
  eq('G5 a second import during the read does not run', [second, ran, said.length, lines().length], [false, 1, 2, 1]);

  finish();
  eq('G6 the first import ends', await first, true);
  eq('G7 free again, the status line gone', [gate.busy, lines().length], [false, 0]);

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

  // A failed import frees the gate and takes its status line away.
  let err = '';
  await gate
    .run('d.pdf', async (st) => {
      st.set({ step: 'pages', done: 3, all: 9 });
      throw new Error('boom');
    })
    .catch((e: Error) => (err = e.message));
  eq('G10 a failed import: the error goes on, the gate is free, no status line', [err, gate.busy, lines().length], ['boom', false, 0]);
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
  eq('S3 a PDF: the step said once, the pages counted beside it', [readingText('a.pdf', { step: 'pages', done: 12, all: 300 }), pageCount({ step: 'pages', done: 12, all: 300 }), pageCount({ step: 'file' })], ['Import „a.pdf“ – čtu strany PDF…', ' 12 / 300', '']);

  const st = new ReadingStatus('velký.pdf');
  eq('S4 nothing shown before the read starts', lines().length, 0);
  st.set({ step: 'file' });
  const l = lines()[0];
  eq('S5 one status line, a live region, filled a frame after it is in the page', [lines().length, l.getAttribute('role'), l.textContent], [1, 'status', '']);
  await frame();
  eq('S6 … then its text', shown(), ['Import „velký.pdf“ – čtu soubor…']);
  st.name = 'jiný.pdf';
  st.set({ step: 'pages', done: 1, all: 2 });
  const [text, count] = [...l.children] as HTMLElement[];
  eq('S7 the same line updated (another file name), the page count not read out', [lines().length, text.textContent, count.textContent, count.getAttribute('aria-hidden')], [1, 'Import „jiný.pdf“ – čtu strany PDF…', ' 1 / 2', 'true']);
  st.set({ step: 'pages', done: 2, all: 2 });
  eq('S8 the next page: only the count changes', [text.textContent, count.textContent], ['Import „jiný.pdf“ – čtu strany PDF…', ' 2 / 2']);
  st.done();
  eq('S9 gone when done', lines().length, 0);
  // A PDF given up after its time limit may still tell a page: never shown again.
  st.set({ step: 'pages', done: 3, all: 9 });
  await frame();
  eq('S10 a step told after done shows nothing', lines().length, 0);
  st.done();
  eq('S11 done twice is harmless', lines().length, 0);

  // Done before its first frame: nothing left behind, and its frame does not fail (an uncaught error).
  const raf = globalThis.requestAnimationFrame;
  let later: FrameRequestCallback | null = null;
  globalThis.requestAnimationFrame = (f: FrameRequestCallback) => ((later = f), 0);
  const quick = new ReadingStatus('malý.fountain');
  quick.set({ step: 'file' });
  quick.done();
  globalThis.requestAnimationFrame = raf;
  let threw = false;
  try {
    (later as FrameRequestCallback | null)?.(0);
  } catch {
    threw = true;
  }
  eq('S12 a quick read: gone, its frame comes to nothing', [lines().length, later !== null, threw], [0, true, false]);
}

// ---- recognising: the status line is gone before the preview opens, and after an error
{
  const st = new ReadingStatus('a.pdf');
  let during: string[] = [];
  const r = await recognise(st, async () => {
    await frame();
    during = shown();
    return 7;
  });
  eq('R1 recognising says so, gives the result, then the line is gone', [during, r, lines().length], [['Import „a.pdf“ – rozpoznávám scénář…'], 7, 0]);
  const st2 = new ReadingStatus('b.pdf');
  let err = '';
  await recognise(st2, async () => Promise.reject(new Error('sken'))).catch((e: Error) => (err = e.message));
  eq('R2 a file that can’t be read: the error goes on, the line is gone', [err, lines().length], ['sken', 0]);
}

// ---- the import command uses them (src/importcmd.ts pulls pdf.js in – read, not loaded)
{
  const src = readFileSync('src/importcmd.ts', 'utf8');
  const pick = src.slice(src.indexOf('async pick()'), src.indexOf('fromPath(path: string)'));
  eq('C1 both file dialogs of „Importovat scénář…“ open through the gate', (pick.match(/gate\.pick\(/g) ?? []).length, 2);
  /** The command without what it hands to the gate (each `gate.pick(…)` call cut out up to its closing bracket). */
  let outside = '';
  for (let i = 0; i < pick.length; ) {
    const at = pick.indexOf('gate.pick(', i);
    if (at < 0) {
      outside += pick.slice(i);
      break;
    }
    outside += pick.slice(i, at);
    let depth = 0;
    let j = at + 'gate.pick'.length;
    do {
      if (pick[j] === '(') depth++;
      else if (pick[j] === ')') depth--;
      j++;
    } while (depth > 0 && j < pick.length);
    i = j;
  }
  eq('C2 no dialog opened and nothing awaited outside the gate', [/\bawait\b/.test(outside), /\b(open|chooseFile)\(/.test(outside)], [false, false]);
  eq('C3 both imports (a path, a File) run through the gate', (src.match(/return gate\.run\(/g) ?? []).length, 2);
  eq('C4 the first reading is recognised with the status line (gone before the preview)', /const first = await recognise\(status, \(\) => parseImport\(src, 'auto', depsFor\(status\)\)\);/.test(src), true);
  eq('C5 a PDF says its pages', /pdfPages\(bytes, status && \(\(done, all\) => status\.set\(\{ step: 'pages', done, all \}\)\)\)/.test(src), true);
  const pdf = readFileSync('src/pdfload.ts', 'utf8');
  eq('C6 pdf.js reading tells each page', /progress\?\.\(n, doc\.numPages\)/.test(pdf), true);
  const open = readFileSync('src/opening.ts', 'utf8');
  const read = open.slice(open.indexOf('async readImportPath('), open.indexOf('async loadContent('));
  eq('C7 the desktop read says when it starts (after the access check and the size)', read.indexOf('reading?.(baseName(path))') > read.indexOf('fileSize(path)') && read.indexOf('reading?.(') < read.indexOf('readFile(path)'), true);
  const css = readFileSync('src/styles/import.css', 'utf8');
  eq('C8 the status line is styled (fixed at the bottom)', /\.import-reading \{[^}]*position: fixed;/.test(css), true);
  const main = readFileSync('src/main.ts', 'utf8');
  eq('C9 Ctrl+Shift+O: a held key does not repeat the command', main.includes('if (!e.repeat && !keyContext(document, null).modalOpen) void scriptImport.pick();'), true);
  // #536: no other project opened while an import runs – Otevřít… (menu, Ctrl+O, Hub) asks before its dialog,
  // a colleague's shared project from the Hub too, the opener (Hub, recent, Explorer, a drop) through `importing`.
  const cmdOpen = main.slice(main.indexOf('async function cmdOpen()'), main.indexOf('/** Ctrl+S'));
  eq('C10 Otevřít… says the import runs before any dialog', /^async function cmdOpen\(\) \{\s*(\/\/[^\n]*\n\s*)?if \(scriptImport\.busy\) return void notify\(IMPORT_BUSY\);\s*try \{/.test(cmdOpen), true);
  eq('C11 the Hub\'s shared project too, before leaving the open one', /openShared: async \(pid\) => \{\s*if \(scriptImport\.busy\) return void notify\(IMPORT_BUSY\);[^\n]*\n\s*if \(!\(await beforeSwitch\(\)\)\) return;/.test(main), true);
  eq('C12 the opener knows when an import runs', main.includes('importing: () => scriptImport.busy,'), true);
  // The start page's other cards and Verze → open a version: said on the card / in the dialog, before anything.
  eq('C14 rescued, unsent, dropped changes, conflict copies and versions refuse during an import', [
    /openRescued: async \(pid\) => \{\s*if \(scriptImport\.busy\) return IMPORT_BUSY;/.test(main),
    main.includes('return scriptImport.busy ? IMPORT_BUSY : openAsUnsaved(u.content, u.title);'),
    /openDropped: async \(d\) => \{\s*if \(scriptImport\.busy\) return IMPORT_BUSY;/.test(main),
    /async function openDeviceCopy\(key: string\): Promise<string \| null> \{\s*if \(scriptImport\.busy\) return IMPORT_BUSY;/.test(main),
    /if \(scriptImport\.busy\) return IMPORT_BUSY;[^\n]*\n\s*const why = await openAsUnsaved\(JSON\.stringify\(p\), cutName\(/.test(main),
  ], [true, true, true, true, true]);
  eq('C15 the backup bar: refused during an import, said and offered again later (its button kept)', /if \(msg === IMPORT_BUSY\) void notify\(msg\);\s*else if \(notices\.shown\?\.backup === b\) \{/.test(main), true);
  eq('C13 the import command tells it (its gate)', /get busy\(\) \{\s*return gate\.busy;\s*\}/.test(src), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
