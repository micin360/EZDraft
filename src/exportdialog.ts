/**
 * The script export dialog (#335, D-162): one dialog for PDF / Final Draft / Fountain / plain text, the
 * options of the chosen format, named presets and the last used options – both only on this device
 * (localStorage; nothing goes into the project or the cloud, so there is nothing to undo).
 *
 * The dialog only collects and checks the options; the export itself is the caller's (`run`).
 */
import { announce } from './announce';
import { openModal } from './focusreturn';
import type { PageSize } from './types';
import {
  cleanExportOptions,
  cleanPresets,
  deletePreset,
  type ExportFormat,
  type ExportOptions,
  type ExportPreset,
  exportPaper,
  findPreset,
  type PageRange,
  parsePageRange,
  PRESET_NAME_MAX,
  presetName,
  rangeWithin,
  savePreset,
  usesPageRange,
} from './exportopts';
import { promptText } from './promptdialog';

/** The last used options (the key of the older print dialog – its options are read as they were). */
export const EXPORT_LAST_KEY = 'aidraft.print';
export const EXPORT_PRESETS_KEY = 'aidraft.exportPresets';

export interface ExportDialogDeps {
  /** The project's own paper. */
  projectSize(): PageSize;
  /** Pages of the script on this paper (to check a page range). */
  pageCount(size: PageSize): number;
  /** Fills what the project owns before the dialog opens (the citation style, D-149). */
  prepare?(form: HTMLFormElement): void;
  /** What the export leaves out of the stash (#355); '' = nothing to say. */
  stashNote?(): string;
  /** What Final Draft cannot do with this project's pages (#697); '' = nothing to say. */
  fdxNote?(): string;
  /** Runs the export with the checked options. */
  run(opts: ExportOptions, range: PageRange | null, form: HTMLFormElement): void;
}

function read<T>(key: string, clean: (raw: unknown) => T): T {
  try {
    return clean(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return clean(null);
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked – the export still runs */
  }
}

export const loadLastExport = (): ExportOptions => read(EXPORT_LAST_KEY, cleanExportOptions);
export const loadPresets = (): ExportPreset[] => read(EXPORT_PRESETS_KEY, cleanPresets);

const SIZE_LABEL: Record<PageSize, string> = { a4: 'A4', letter: 'US Letter' };

export function createExportDialog(deps: ExportDialogDeps) {
  const dlg = document.getElementById('dlg-print') as HTMLDialogElement;
  const form = document.getElementById('form-print') as HTMLFormElement;
  const field = <T>(n: string) => form.elements.namedItem(n) as unknown as T;
  const check = (n: string) => field<HTMLInputElement>(n);
  const radios = (n: string) => field<RadioNodeList>(n);
  const presetSel = field<HTMLSelectElement>('preset');
  const pagesInput = field<HTMLInputElement>('pages');
  const paperSel = field<HTMLSelectElement>('paper');
  const submit = form.querySelector<HTMLButtonElement>('button[value="print"]')!;
  const delBtn = form.querySelector<HTMLButtonElement>('[data-preset="delete"]')!;
  const paperNote = form.querySelector<HTMLElement>('.export-paper-note')!;
  const pagesError = form.querySelector<HTMLElement>('.export-pages-error')!;
  const stashNote = form.querySelector<HTMLElement>('.export-stash-note');
  const fdxNote = form.querySelector<HTMLElement>('.export-fdx-note');
  const notesNote = form.querySelector<HTMLElement>('.export-notes-note');

  const format = (): ExportFormat => cleanExportOptions({ format: radios('format').value }).format;

  function fill(o: ExportOptions) {
    radios('format').value = o.format;
    check('titlePage').checked = o.titlePage;
    check('intro').checked = o.intro;
    check('sceneNumbers').checked = o.sceneNumbers;
    check('onlyRevised').checked = o.onlyRevised;
    check('colors').checked = o.colors;
    check('sources').checked = o.sources;
    check('alts').checked = o.alts;
    check('inlineNotes').checked = o.inlineNotes;
    check('paginated').checked = o.paginated;
    check('highlight').checked = o.highlight;
    radios('revisions').value = o.revisions;
    radios('notes').value = o.notes;
    field<HTMLInputElement>('watermark').value = o.watermark;
    pagesInput.value = o.pages;
    paperSel.value = o.paper;
    update();
  }

  function collect(): ExportOptions {
    return cleanExportOptions({
      format: format(),
      titlePage: check('titlePage').checked,
      intro: check('intro').checked,
      sceneNumbers: check('sceneNumbers').checked,
      onlyRevised: check('onlyRevised').checked,
      revisions: radios('revisions').value,
      notes: radios('notes').value,
      colors: check('colors').checked,
      sources: check('sources').checked,
      alts: check('alts').checked,
      inlineNotes: check('inlineNotes').checked,
      watermark: field<HTMLInputElement>('watermark').value,
      pages: pagesInput.value,
      paper: paperSel.value,
      paginated: check('paginated').checked,
      highlight: check('highlight').checked,
    });
  }

  /** Shows the options of the chosen format, the paper note, the label of the button. */
  function update() {
    const f = format();
    for (const el of Array.from(form.querySelectorAll<HTMLElement>('[data-formats]'))) {
      el.hidden = !(el.dataset.formats ?? '').split(' ').includes(f);
    }
    // A page range of continuous text has no pages to count.
    pagesInput.disabled = !usesPageRange({ format: f, paginated: check('paginated').checked, notes: radios('notes').value as ExportOptions['notes'] });
    const own = deps.projectSize();
    const paper = paperSel.value === 'a4' || paperSel.value === 'letter' ? paperSel.value : own;
    paperNote.hidden = f !== 'pdf' || paper === own;
    paperNote.textContent = `Projekt má formát ${SIZE_LABEL[own]}: strany výstupu se mohou lišit od editoru. Formát projektu se nemění.`;
    // Only the revised pages: no working notes (#372, #499) – the option off for it, and said why.
    const onlyRevised = f === 'pdf' && check('onlyRevised').checked;
    check('inlineNotes').disabled = onlyRevised;
    if (notesNote) notesNote.hidden = !onlyRevised;
    if (stashNote) {
      stashNote.textContent = deps.stashNote?.() ?? '';
      stashNote.hidden = !stashNote.textContent;
    }
    if (fdxNote) {
      fdxNote.textContent = f === 'fdx' ? (deps.fdxNote?.() ?? '') : '';
      fdxNote.hidden = !fdxNote.textContent;
    }
    submit.textContent = f === 'pdf' ? 'Tisk / PDF' : 'Exportovat';
    submit.title = `${submit.textContent} (Enter)`;
    delBtn.disabled = !presetSel.value;
    setPagesError('');
  }

  function setPagesError(msg: string) {
    pagesInput.setCustomValidity(msg);
    pagesError.textContent = msg;
    pagesError.hidden = !msg;
    // The focus comes to the field, whose description says it; already in it (Enter), nothing would (#598).
    if (document.activeElement === pagesInput) announce(msg, { urgent: true });
    if (msg) pagesInput.setAttribute('aria-invalid', 'true');
    else pagesInput.removeAttribute('aria-invalid');
  }

  function renderPresets(selected = '') {
    const list = loadPresets();
    const first = document.createElement('option');
    first.value = '';
    first.textContent = '– poslední použité volby –';
    presetSel.replaceChildren(
      first,
      ...list.map((p) => {
        const o = document.createElement('option');
        o.value = p.name;
        o.textContent = p.name;
        return o;
      }),
    );
    presetSel.value = findPreset(list, selected)?.name ?? '';
    delBtn.disabled = !presetSel.value;
  }

  /** The page range of these options, checked; a message under the field when wrong. */
  function checkedRange(o: ExportOptions): { ok: boolean; range: PageRange | null } {
    if (!usesPageRange(o)) return { ok: true, range: null };
    const r = parsePageRange(o.pages);
    if (!r.ok) {
      setPagesError(r.error);
      return { ok: false, range: null };
    }
    const count = deps.pageCount(exportPaper(o, deps.projectSize()));
    if (!rangeWithin(r.range, count)) {
      setPagesError(`Scénář má jen ${count} ${count === 1 ? 'stranu' : count < 5 ? 'strany' : 'stran'} – rozsah sahá za jeho konec.`);
      return { ok: false, range: null };
    }
    return { ok: true, range: r.range };
  }

  form.addEventListener('change', (e) => {
    const t = e.target as HTMLElement;
    if (t === presetSel) {
      const p = findPreset(loadPresets(), presetSel.value);
      fill(p ? p.opts : loadLastExport());
      return;
    }
    update();
  });
  pagesInput.addEventListener('input', () => setPagesError(''));

  form.querySelector('[data-preset="save"]')!.addEventListener('click', async () => {
    const name = await promptText('Uložit předvolbu exportu', `Název předvolby (nejvýš ${PRESET_NAME_MAX} znaků; stejný název přepíše předvolbu)`, presetSel.value, 'Uložit');
    if (name === null) return;
    const res = savePreset(loadPresets(), name, collect());
    if (res.error) {
      setPagesError('');
      presetSel.setCustomValidity(res.error);
      presetSel.reportValidity();
      presetSel.setCustomValidity('');
      return;
    }
    write(EXPORT_PRESETS_KEY, res.list);
    renderPresets(presetName(name));
  });
  delBtn.addEventListener('click', () => {
    if (!presetSel.value) return;
    write(EXPORT_PRESETS_KEY, deletePreset(loadPresets(), presetSel.value));
    renderPresets();
  });

  form.addEventListener('submit', (e) => {
    const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.value !== 'print') return;
    const opts = collect();
    const r = checkedRange(opts);
    if (!r.ok) {
      e.preventDefault();
      pagesInput.focus();
      return;
    }
    write(EXPORT_LAST_KEY, opts);
    deps.run(opts, r.range, form);
  });

  return {
    /** Opens the dialog with the last used options; `f` chooses the format (Ctrl+P = PDF). */
    open(f?: ExportFormat) {
      const last = loadLastExport();
      renderPresets();
      deps.prepare?.(form);
      fill(f ? { ...last, format: f } : last);
      openModal(dlg);
    },
  };
}
