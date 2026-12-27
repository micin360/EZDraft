/**
 * Preview of a script import (#301): what was recognised – the elements with their types, counts, the
 * title page and notes – before anything is opened. „Importovat“ opens it as a new project, „Zrušit“ / Esc
 * changes nothing. Plain text and Word documents can be read again as Fountain or by their indentation.
 * The file's text is only ever set as text (textContent), never as HTML.
 */
import { describeDialog } from './announce';
import { openModal } from './focusreturn';
import { ELEMENT_LABELS, ELEMENT_ORDER } from './types';
import { countTypes, FORMAT_LABELS, type ImportPick, type ImportResult, type TextMode } from './scriptimport';
import { characterName } from './scenes';
import { clipText } from './shorttext';

/** Rows shown at most (the rest is counted). */
export const PREVIEW_ROWS = 400;
/** Characters of one row's text shown. */
const ROW_CHARS = 240;
/** Characters of the subtitle shown (read with the dialog's name). */
const SUB_CHARS = 120;
/** Characters of a cue that tell one name from another. */
const NAME_CHARS = 100;

const MODE_LABELS: Record<TextMode, string> = { auto: 'Automaticky', fountain: 'Jako Fountain', layout: 'Podle odsazení' };

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;
const TYPE_PLURALS: Record<string, [string, string, string]> = {
  scene: ['scéna', 'scény', 'scén'],
  action: ['akce', 'akce', 'akcí'],
  character: ['postava', 'postavy', 'postav'],
  parenthetical: ['poznámka v závorce', 'poznámky v závorce', 'poznámek v závorce'],
  dialogue: ['replika', 'repliky', 'replik'],
  transition: ['přechod', 'přechody', 'přechodů'],
  shot: ['záběr', 'záběry', 'záběrů'],
  general: ['obecný text', 'obecné texty', 'obecných textů'],
  act: ['nový akt', 'nové akty', 'nových aktů'],
  note: ['pracovní poznámka', 'pracovní poznámky', 'pracovních poznámek'],
  image: ['obrázek', 'obrázky', 'obrázků'],
};

/** The counts line: "12 scén · 140 akcí · 5 postav …" (types with none left out); of characters the names, not their lines (#697). */
export function summaryText(r: ImportResult): string {
  const c = countTypes(r.blocks);
  c.character = new Set(r.blocks.flatMap((b) => (b.type === 'character' ? characterName(clipText(b.text, NAME_CHARS)).normalize('NFC') || [] : []))).size;
  const parts = ELEMENT_ORDER.filter((t) => c[t] > 0).map((t) => plural(c[t], ...TYPE_PLURALS[t]));
  return parts.length ? parts.join(' · ') : 'Soubor neobsahuje žádný text scénáře.';
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The authors of a title page (one on each line) in one line: „Jan Novák, Eva Malá“, „Jan Novák a Eva Malá“. */
const authorLine = (author: string): string =>
  clipText(author, 1000)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .reduce((s, l) => (!s ? l : `${s}${/[,;]$|(?:^|\s)(?:a|and|&)$/i.test(s) || /^(?:a|and|&)(?:\s|$)/i.test(l) ? '' : ','} ${l}`), '');

/**
 * Shows the preview. `reparse` reads the file again in another mode (offered when `result.modes`).
 * Resolves to the result to import with what of it is taken (revisions, notes – both on by default), or null
 * when cancelled.
 */
export function showImportPreview(fileName: string, first: ImportResult, reparse?: (mode: TextMode) => Promise<ImportResult>): Promise<{ result: ImportResult; pick: ImportPick } | null> {
  return new Promise((resolve) => {
    let result = first;
    let mode: TextMode = 'auto';
    /** Only the latest reading counts (a slower earlier one never overwrites it). */
    let reading = 0;
    const d = el('dialog', 'prompt-dialog import-preview');
    d.setAttribute('aria-labelledby', 'import-preview-title');
    const form = el('form');
    form.method = 'dialog';
    const h2 = el('h2', '', 'Import scénáře');
    h2.id = 'import-preview-title';
    const file = el('p', 'ip-file');
    const title = el('p', 'ip-title');
    const summary = el('p', 'ip-summary');
    summary.setAttribute('aria-live', 'polite');
    const notes = el('ul', 'ip-notes');
    const list = el('ol', 'ip-list');
    list.setAttribute('aria-label', 'Rozpoznané prvky scénáře');
    list.tabIndex = 0;
    const more = el('p', 'ip-more muted');

    let modes: HTMLElement | null = null;
    if (first.modes && reparse) {
      modes = el('fieldset', 'ip-modes');
      modes.append(el('legend', '', 'Rozpoznat prvky'));
      for (const m of ['auto', 'fountain', 'layout'] as TextMode[]) {
        const lab = el('label');
        const r = el('input');
        r.type = 'radio';
        r.name = 'ip-mode';
        r.value = m;
        r.checked = m === mode;
        r.addEventListener('change', async () => {
          if (!r.checked) return;
          mode = m;
          const mine = ++reading;
          okBtn.disabled = true;
          summary.textContent = 'Načítám…';
          let next: ImportResult;
          try {
            next = await reparse(m);
          } catch (e) {
            if (mine === reading) summary.textContent = e instanceof Error ? e.message : String(e);
            return;
          }
          if (mine !== reading) return;
          result = next;
          okBtn.disabled = false;
          render();
        });
        lab.append(r, ` ${MODE_LABELS[m]}`);
        modes.append(lab);
      }
    }

    // Revisions (FDX) and notes (Fountain [[ ]], the ScriptNotes of an FDX) – each can be left out (on by default).
    const extras = el('div', 'ip-extras');
    const check = (label: string) => {
      const lab = el('label', 'ip-check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = true;
      const span = el('span', '', label);
      lab.append(box, span);
      return { lab, box, span };
    };
    const revBox = check('');
    const noteBox = check('');
    extras.append(revBox.lab, noteBox.lab);

    const actions = el('div', 'dlg-actions');
    const cancel = el('button', 'btn', 'Zrušit');
    // Not a submit button: Enter on a choice (a radio, a box) submits with the first submit button –
    // „Importovat“, never „Zrušit“. Esc closes the dialog as before.
    cancel.type = 'button';
    cancel.value = 'cancel';
    cancel.addEventListener('click', () => d.close());
    const okBtn = el('button', 'btn primary', 'Importovat');
    okBtn.value = 'ok';
    actions.append(cancel, okBtn);

    const render = () => {
      file.textContent = `„${fileName}“ · ${FORMAT_LABELS[result.format]}${result.layout ? ' · rozpoznáno podle odsazení' : ''}`;
      const m = result.meta;
      const whole = clipText(m.subtitle ?? '', 1000).replace(/\s+/g, ' ').trim();
      const sub = whole.length > SUB_CHARS ? `${clipText(whole, SUB_CHARS)}…` : whole;
      title.textContent = m.title ? `Titulní strana: ${m.title}${sub ? ` (podtitul: ${sub})` : ''}${m.author ? ` – ${authorLine(m.author)}` : ''}` : '';
      title.hidden = !m.title;
      summary.textContent = summaryText(result);
      notes.replaceChildren(...result.notes.map((n) => el('li', '', n)));
      notes.hidden = !result.notes.length;
      const rows = result.blocks.slice(0, PREVIEW_ROWS).map((b) => {
        const li = el('li', 'ip-row');
        li.dataset.type = b.type;
        const text = b.text.length > ROW_CHARS ? `${clipText(b.text, ROW_CHARS)}…` : b.text;
        li.append(el('span', 'ip-type', ELEMENT_LABELS[b.type]), el('span', 'ip-text', text || '(prázdné)'));
        return li;
      });
      list.replaceChildren(...rows);
      const rest = result.blocks.length - rows.length;
      more.textContent = rest > 0 ? `… a ${plural(rest, 'další prvek', 'další prvky', 'dalších prvků')}` : '';
      more.hidden = rest <= 0;
      okBtn.disabled = !result.blocks.length;
      const revs = result.revisions?.list.length ?? 0;
      const marked = Object.keys(result.revisions?.marks ?? {}).length;
      revBox.span.textContent = `Importovat revize: ${plural(revs, 'sada', 'sady', 'sad')} (${plural(marked, 'označený prvek', 'označené prvky', 'označených prvků')})`;
      revBox.lab.hidden = !revs;
      // [[ ]] alone on a line = a working note in the script (#341, D-165), inside a line = a ScriptNote.
      const sn = result.scriptNotes.length;
      const wn = result.blocks.filter((b) => b.type === 'note').length;
      const n = sn + wn;
      noteBox.span.textContent = `Importovat poznámky${result.format === 'fdx' ? '' : ' [[ ]]'}: ${[wn ? `${plural(wn, ...TYPE_PLURALS.note)} ve scénáři` : '', sn ? `${sn} jako ScriptNotes na okraji` : ''].filter(Boolean).join(', ')}`;
      noteBox.lab.hidden = !n;
      extras.hidden = !revs && !n;
    };
    render();

    form.append(h2, file, title, ...(modes ? [modes] : []), summary, notes, extras, list, more, el('p', 'ip-hint muted', 'Importem vznikne nový projekt – otevřený projekt ani soubor se nezmění.'), actions);
    d.append(form);
    document.body.append(d);
    describeDialog(d, [file, title, summary, notes]); // what was found and what is warned of: the focus is on „Importovat“ (#697)
    let chosen = false;
    form.addEventListener('submit', (e) => {
      chosen = (e as SubmitEvent).submitter === okBtn && !okBtn.disabled;
    });
    d.addEventListener('close', () => {
      d.remove();
      resolve(chosen ? { result, pick: { revisions: revBox.box.checked, notes: noteBox.box.checked } } : null);
    });
    openModal(d);
    okBtn.focus();
  });
}
