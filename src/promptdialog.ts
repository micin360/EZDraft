/** Small text prompt (window.prompt is not available in every web view). `ok` names the action
 *  of the confirm button (Uložit, Přejmenovat, …) – never a fixed word for every use. */
export function promptText(title: string, label: string, value: string, ok: string): Promise<string | null> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'prompt-dialog';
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
    cancel.value = 'cancel';
    cancel.textContent = 'Zrušit';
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
    d.showModal();
    input.select();
  });
}
