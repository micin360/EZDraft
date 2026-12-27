import { openModal } from './focusreturn';
import { showWindow } from './startcover';

let texts = 0;

/** Small text prompt (window.prompt is not available in every web view). `ok` names the action
 *  of the confirm button (Uložit, Přejmenovat, …) – never a fixed word for every use. */
export function promptText(title: string, label: string, value: string, ok: string): Promise<string | null> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'prompt-dialog';
    d.setAttribute('aria-label', title);
    const form = document.createElement('form');
    form.method = 'dialog';
    const h2 = document.createElement('h2');
    h2.textContent = title;
    const l = document.createElement('label');
    l.textContent = label;
    const input = document.createElement('input');
    input.value = value;
    l.append(input);
    const actions = document.createElement('div');
    actions.className = 'dlg-actions';
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    // Not a submit button: Enter in the field submits with the first submit button – that must be the
    // confirming one, never „Zrušit“ (a typed name thrown away). Esc closes the dialog as before.
    cancel.type = 'button';
    cancel.value = 'cancel';
    cancel.textContent = 'Zrušit';
    cancel.addEventListener('click', () => d.close());
    const okBtn = document.createElement('button');
    okBtn.className = 'btn primary';
    okBtn.value = 'ok';
    okBtn.textContent = ok;
    actions.append(cancel, okBtn);
    form.append(h2, l, actions);
    d.append(form);
    document.body.append(d);
    let result: string | null = null;
    form.addEventListener('submit', (e) => {
      if ((e as SubmitEvent).submitter === okBtn && input.value.trim()) result = input.value.trim();
    });
    d.addEventListener('close', () => {
      d.remove();
      resolve(result);
    });
    void showWindow(); // asked during the start: its window may still be hidden (D-214)
    openModal(d);
    input.select();
  });
}

/**
 * A question with more answers than OK / Cancel (#245: „Převést na první scénu“ / „Zahodit“ / „Zrušit“) –
 * the native dialogs have two buttons only. Resolves to the chosen value; „Zrušit“, Esc or a tap on the
 * backdrop = null. The first choice is the default (focused). `cancel` null = no „Zrušit“ (a choice does nothing).
 * `signal` aborted = the question no longer applies: it closes (null).
 */
export function chooseAction(title: string, message: string, choices: { value: string; label: string }[], cancelLabel: string | null = 'Zrušit', signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    const d = document.createElement('dialog');
    d.className = 'prompt-dialog choose-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    const h2 = document.createElement('h2');
    h2.textContent = title;
    const p = document.createElement('p');
    p.className = 'choose-text';
    p.textContent = message;
    // Read as it opens: the focus goes to a button, past the question (#598).
    p.id = `choose-text-${++texts}`;
    d.setAttribute('aria-label', title);
    d.setAttribute('aria-describedby', p.id);
    const actions = document.createElement('div');
    actions.className = 'dlg-actions';
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.value = '';
    cancel.textContent = cancelLabel;
    const btns = choices.map((c, i) => {
      const b = document.createElement('button');
      b.className = i === 0 ? 'btn primary' : 'btn';
      b.value = c.value;
      b.textContent = c.label;
      return b;
    });
    actions.append(...(cancelLabel ? [cancel] : []), ...[...btns].reverse());
    form.append(h2, p, actions);
    d.append(form);
    document.body.append(d);
    let result: string | null = null;
    form.addEventListener('submit', (e) => {
      const by = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      result = by && by !== cancel && choices.some((c) => c.value === by.value) ? by.value : null;
    });
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close(); // tap on the backdrop
    });
    const end = () => d.close();
    signal?.addEventListener('abort', end);
    d.addEventListener('close', () => {
      signal?.removeEventListener('abort', end);
      d.remove();
      resolve(result);
    });
    void showWindow(); // asked during the start: its window may still be hidden (D-214)
    openModal(d);
    btns[0]?.focus();
  });
}
