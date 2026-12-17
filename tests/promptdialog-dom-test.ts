// The small text prompt (main.ts and the versions dialog): its confirm button names the action it
// confirms – „Uložit“ when saving a version, „Přejmenovat“ when renaming – never one fixed word.
import { settle } from './dom-setup';
const { promptText } = await import('../src/promptdialog');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const dlg = () => document.querySelector<HTMLDialogElement>('dialog.prompt-dialog');
const buttons = () => [...dlg()!.querySelectorAll('button')].map((b) => [b.textContent, b.className]);

for (const ok of ['Uložit', 'Přejmenovat', 'Ponechat']) {
  const p = promptText('Titulek', 'Název', ' Starý ', ok);
  eq(`buttons for „${ok}“`, buttons(), [['Zrušit', 'btn'], [ok, 'btn primary']]);
  eq('open as a modal with title and value', [dlg()!.open, dlg()!.querySelector('h2')!.textContent, dlg()!.querySelector('input')!.value], [true, 'Titulek', ' Starý ']);
  dlg()!.querySelector('input')!.value = '  Nový  ';
  dlg()!.querySelector('form')!.requestSubmit(dlg()!.querySelector<HTMLButtonElement>('.btn.primary')!);
  dlg()?.close(); // a form with method=dialog closes it already; harmless if not
  await settle(10);
  eq(`„${ok}“ gives the trimmed text and removes the dialog`, [await p, dlg()], ['Nový', null]);
}
{
  const p = promptText('Titulek', 'Název', 'x', 'Uložit');
  dlg()!.querySelector('form')!.requestSubmit(dlg()!.querySelector<HTMLButtonElement>('.btn:not(.primary)')!);
  dlg()?.close(); // a form with method=dialog closes it already; harmless if not
  await settle(10);
  eq('„Zrušit“ gives null and removes the dialog', [await p, dlg()], [null, null]);
}
{
  const p = promptText('Titulek', 'Název', '   ', 'Uložit');
  dlg()!.querySelector('form')!.requestSubmit(dlg()!.querySelector<HTMLButtonElement>('.btn.primary')!);
  dlg()?.close();
  await settle(10);
  eq('confirming only spaces gives null', [await p, dlg()], [null, null]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
