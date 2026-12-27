// Paragraph alternates in the script export dialog (#346, D-172 with #335, D-162): the option „Zahrnout
// alternativy odstavců“ only with PDF, off by default, remembered on this device (also from the older print
// dialog's stored options); the PDF gets the „Alternativy“ appendix only when asked, never in Sides.
// The app's modules are imported after the DOM is installed (never reordered before it).
import './dom-setup';
import { readProjectFile } from './css-util';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { createExportDialog, EXPORT_LAST_KEY } = await import('../src/exportdialog');
const { cleanExportOptions, DEFAULT_EXPORT } = await import('../src/exportopts');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
type ExportOptions = import('../src/exportopts').ExportOptions;
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- stored options
{
  eq('off by default (as before in Tisk / PDF)', [DEFAULT_EXPORT.alts, DEFAULT_PRINT.alts, cleanExportOptions(null).alts], [false, false, false]);
  eq('an older print dialog’s stored „alts“ is kept', cleanExportOptions({ alts: true, sources: true }).alts, true);
  eq('a wrong value = off', [cleanExportOptions({ alts: 'yes' }).alts, cleanExportOptions({ alts: 1 }).alts], [false, false]);
}

// ---- the dialog with the real markup of index.html
const html = readProjectFile('index.html');
const dlgHtml = /<dialog id="dlg-print"[\s\S]*?<\/dialog>/.exec(html)![0];
document.body.insertAdjacentHTML('beforeend', dlgHtml);
const dlg = document.getElementById('dlg-print') as HTMLDialogElement;
const form = document.getElementById('form-print') as HTMLFormElement;
const box = form.elements.namedItem('alts') as HTMLInputElement;
// happy-dom: RadioNodeList.value is read-only there – a browser sets it by checking the radio of that value.
{
  const proto = Object.getPrototypeOf(form.elements.namedItem('format')) as object;
  Object.defineProperty(proto, 'value', {
    configurable: true,
    get(this: ArrayLike<HTMLInputElement>) {
      return Array.from(this).find((r) => r.checked)?.value ?? '';
    },
    set(this: ArrayLike<HTMLInputElement>, v: string) {
      for (const r of Array.from(this)) r.checked = r.value === v;
    },
  });
}
const row = box.closest('[data-formats]') as HTMLElement | null;
eq('the option is in the export dialog, only for PDF', [!!box, row?.dataset.formats], [true, 'pdf']);
eq('its label says the pages stay the same', /alternativy odstavců/i.test(box.closest('label')!.textContent ?? '') && /strany scénáře se nemění/.test(box.closest('label')!.textContent ?? ''), true);

const runs: ExportOptions[] = [];
localStorage.removeItem(EXPORT_LAST_KEY);
let fdxSays = 'Počet stran je pevný.';
const dialog = createExportDialog({ projectSize: () => 'a4', pageCount: () => 10, fdxNote: () => fdxSays, run: (o) => runs.push(o) });
const submit = () => {
  const btn = form.querySelector<HTMLButtonElement>('button[value="print"]')!;
  const ev = new Event('submit', { cancelable: true }) as Event & { submitter?: HTMLElement };
  Object.defineProperty(ev, 'submitter', { value: btn });
  form.dispatchEvent(ev);
  dlg.close();
};
const pick = (f: string) => {
  (form.elements.namedItem('format') as RadioNodeList).value = f;
  form.querySelector<HTMLInputElement>(`input[name="format"][value="${f}"]`)!.dispatchEvent(new Event('change', { bubbles: true }));
};

// #697: what Final Draft cannot do is said before the export, for its format only.
{
  const note = document.querySelector<HTMLElement>('.export-fdx-note')!;
  const close = () => (document.getElementById('dlg-print') as HTMLDialogElement).close();
  const seen: unknown[] = [];
  for (const f of ['fdx', 'pdf', 'fountain'] as const) {
    dialog.open(f);
    seen.push([note.hidden, note.textContent]);
    close();
  }
  fdxSays = '';
  dialog.open('fdx');
  seen.push(note.hidden);
  close();
  eq('#697 the note on Final Draft', seen, [[false, 'Počet stran je pevný.'], [true, ''], [true, ''], true]);
}
dialog.open('pdf');
eq('PDF: shown, unchecked at first', [row!.hidden, box.checked], [false, false]);
pick('fountain');
eq('Fountain: hidden', row!.hidden, true);
pick('fdx');
eq('Final Draft: hidden', row!.hidden, true);
pick('txt');
eq('plain text: hidden', row!.hidden, true);
pick('pdf');
box.checked = true;
submit();
eq('checked = the export asks for the appendix', runs.at(-1)?.alts, true);
eq('…remembered on this device', JSON.parse(localStorage.getItem(EXPORT_LAST_KEY) ?? '{}').alts, true);
dialog.open();
eq('…and checked when the dialog opens again', box.checked, true);
box.checked = false;
submit();
eq('unchecked = no appendix', runs.at(-1)?.alts, false);
localStorage.setItem(EXPORT_LAST_KEY, JSON.stringify({ alts: true }));
dialog.open('pdf');
eq('an older stored „alts“ checks it', box.checked, true);
localStorage.removeItem(EXPORT_LAST_KEY);

// ---- #499: only the revised pages print no working notes – „na okraj“ is off for it, and the dialog says why
{
  dialog.open('pdf');
  const only = form.elements.namedItem('onlyRevised') as HTMLInputElement;
  const notes = form.elements.namedItem('inlineNotes') as HTMLInputElement;
  const why = form.querySelector<HTMLElement>('.export-notes-note')!;
  notes.checked = true;
  only.checked = false;
  only.dispatchEvent(new Event('change', { bubbles: true }));
  eq('#499 all pages: the notes option on offer, no note', [notes.disabled, why.hidden], [false, true]);
  only.checked = true;
  only.dispatchEvent(new Event('change', { bubbles: true }));
  eq('#499 only the revised pages: the notes option off, the reason shown', [notes.disabled, why.hidden, /jen stránek změněných v aktuální revizi[\s\S]*poznámky nezahrnuje/.test(why.textContent ?? '')], [true, false, true]);
  pick('fountain');
  eq('#499 … not for another format', why.hidden, true);
  pick('pdf');
  only.checked = false;
  only.dispatchEvent(new Event('change', { bubbles: true }));
  eq('#499 unticked again: on offer, the choice kept', [notes.disabled, notes.checked, why.hidden], [false, true, true]);
  notes.checked = false;
  dlg.close();
  localStorage.removeItem(EXPORT_LAST_KEY);
}

// ---- the PDF: the appendix only when asked, never in Sides, pages of this export's paper
{
  (window as unknown as { print: () => void }).print = () => undefined;
  const root = document.createElement('div');
  root.id = 'print-root';
  document.body.append(root);
  const p: Project = newProject();
  p.blocks = [
    { id: 'h1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Ticho.' },
  ];
  p.alts = [{ id: 'x1', b: 'a1', type: 'action', text: 'Hluk.', at: 0, o: 0 }];
  const sc = getScenes(p.blocks);
  const ctx = { labels: new Map(sc.map((x) => [x.id, x.label])), scenes: sc, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) };
  const count = (o: Partial<typeof DEFAULT_PRINT>, sides?: { sceneIds: Set<string>; label: string }) => {
    printProject(p, { ...DEFAULT_PRINT, titlePage: false, ...o }, { ...ctx, sides } as never);
    return root.querySelectorAll('.print-alts').length;
  };
  eq('PDF: no appendix by default, one when asked, also on other paper, never in Sides', [count({}), count({ alts: true }), count({ alts: true, paper: 'letter' }), count({ alts: true }, { sceneIds: new Set(['h1']), label: 'SIDES' })], [0, 1, 1, 0]);
  const q: Project = newProject();
  q.blocks = [
    { id: 'h1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'c1', type: 'character', text: 'HANA' },
    { id: 'd1', type: 'dialogue', text: 'Kde jsi byl?' },
    { id: 'c2', type: 'character', text: 'PETR', dual: 1 },
    { id: 'd2', type: 'dialogue', text: 'Nikde.' },
  ];
  q.alts = [{ id: 'x2', b: 'd2', type: 'dialogue', text: 'Všude.', at: 0, o: 0 }];
  const qs = getScenes(q.blocks);
  printProject(q, { ...DEFAULT_PRINT, titlePage: false, alts: true }, { labels: new Map(qs.map((x) => [x.id, x.label])), scenes: qs, blockOrder: new Map(q.blocks.map((b, i) => [b.id, i])) } as never);
  const qa = root.querySelector('.print-alts')?.textContent ?? '';
  eq('dual dialogue: the appendix has the pair’s speech and its alternate', [qa.includes('Nikde.'), qa.includes('Všude.')], [true, true]);
  printProject(p, { ...DEFAULT_PRINT, titlePage: false, alts: true }, ctx as never);
  eq('…with the alternate and its page', /Hluk\./.test(root.querySelector('.print-alts')?.textContent ?? '') && /s\. 1/.test(root.querySelector('.print-alts')?.textContent ?? ''), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
