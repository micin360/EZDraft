// The small text prompt (main.ts and the versions dialog): its confirm button names the action it
// confirms – „Uložit“ when saving a version, „Přejmenovat“ when renaming – never one fixed word.
// Enter in the field confirms (the form's default button is the confirming one, never „Zrušit“ – a typed
// version name was thrown away), Esc and „Zrušit“ cancel. The same in the import preview (#301).
import { settle } from './dom-setup';
import { cpuMs } from './cputime';
import type { ImportResult } from '../src/scriptimport';
import type { ElementType } from '../src/types';
const { chooseAction, promptText } = await import('../src/promptdialog');
const { showImportPreview, summaryText } = await import('../src/importpreview');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const dlg = () => document.querySelector<HTMLDialogElement>('dialog.prompt-dialog');
const buttons = () => [...dlg()!.querySelectorAll('button')].map((b) => [b.textContent, b.className]);
/**
 * Enter in a field of the form = implicit submission (HTML): submitted by the form's default button, the
 * first submit button in tree order.
 */
const enter = (form: HTMLFormElement) => {
  const def = [...form.querySelectorAll('button')].find((b) => b.type === 'submit');
  form.requestSubmit(def);
};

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
  dlg()!.querySelector<HTMLButtonElement>('.btn:not(.primary)')!.click();
  await settle(10);
  eq('„Zrušit“ gives null and removes the dialog', [await p, dlg()], [null, null]);
}
{
  const p = promptText('Uložit verzi', 'Název verze', '', 'Uložit');
  const form = dlg()!.querySelector('form')!;
  eq('Enter: the default button is the confirming one', [...form.querySelectorAll('button')].find((b) => b.type === 'submit')?.textContent, 'Uložit');
  dlg()!.querySelector('input')!.value = 'Druhý draft';
  enter(form);
  dlg()?.close();
  await settle(10);
  eq('Enter in the field keeps the typed name', [await p, dlg()], ['Druhý draft', null]);
}
{
  const p = promptText('Uložit verzi', 'Název verze', '', 'Uložit');
  dlg()!.querySelector('input')!.value = 'Zahodit';
  dlg()!.dispatchEvent(new Event('cancel'));
  dlg()?.close(); // Esc: the browser fires cancel, then closes (the app has by then, #794)
  await settle(10);
  eq('Esc gives null and removes the dialog', [await p, dlg()], [null, null]);
}
{
  // The import preview: Enter on a choice imports, „Zrušit“ and Esc cancel.
  const result: ImportResult = { format: 'fountain', meta: {}, blocks: [{ id: 'b1', type: 'action', text: 'Ahoj.' }], sceneLock: null, notes: [], layout: false, modes: false, revisions: null, scriptNotes: [] };
  const pv = () => document.querySelector<HTMLDialogElement>('dialog.import-preview');
  const p1 = showImportPreview('a.fountain', result);
  enter(pv()!.querySelector('form')!);
  pv()?.close();
  await settle(10);
  eq('import preview: Enter imports', [(await p1)?.result.blocks.length, pv()], [1, null]);
  const p2 = showImportPreview('a.fountain', result);
  [...pv()!.querySelectorAll('button')].find((b) => b.textContent === 'Zrušit')!.click();
  await settle(10);
  eq('import preview: „Zrušit“ cancels', [await p2, pv()], [null, null]);
  const p3 = showImportPreview('a.fountain', result);
  pv()!.close();
  await settle(10);
  eq('import preview: Esc cancels', [await p3, pv()], [null, null]);
  // The notes of a file (#601): their count and the box that leaves them out; „[[ ]]“ only where it is written so.
  const noteLab = () => [...pv()!.querySelectorAll<HTMLElement>('.ip-check')].find((l) => l.textContent!.includes('poznámky'))!;
  const p4 = showImportPreview('a.fdx', { ...result, format: 'fdx', scriptNotes: [{ blockId: 'b1', text: 'x' }, { blockId: 'b1', text: 'y' }] });
  eq('import preview: the ScriptNotes of an FDX counted', [noteLab().hidden, noteLab().textContent], [false, 'Importovat poznámky: 2 jako ScriptNotes na okraji']);
  noteLab().querySelector('input')!.checked = false;
  enter(pv()!.querySelector('form')!);
  pv()?.close();
  await settle(10);
  eq('import preview: unticked, the notes are not picked', (await p4)?.pick, { revisions: true, notes: false });
  for (const [author, line] of [['Jan Novák\nEva Malá', 'Jan Novák, Eva Malá'], ['Jan Novák\na\nEva Malá', 'Jan Novák a Eva Malá'], ['Jan Novák,\nEva Malá\n& Olga', 'Jan Novák, Eva Malá & Olga'], ['Jan Novák', 'Jan Novák']]) {
    const pa = showImportPreview('a.pdf', { ...result, meta: { title: 'Dům', author } });
    eq(`#690 the authors in the preview: ${line}`, pv()!.querySelector('.ip-title')!.textContent, `Titulní strana: Dům – ${line}`);
    pv()!.close();
    await pa;
  }
  {
    const line = async (meta: ImportResult['meta']) => {
      const pa = showImportPreview('a.pdf', { ...result, meta });
      const t = pv()!.querySelector('.ip-title')!.textContent;
      pv()!.close();
      await pa;
      return t;
    };
    eq('#707 the subtitle in the preview', [await line({ title: 'Dům', subtitle: 'Příběh\nz hor', author: 'Eva Malá' }), await line({ title: 'Dům', subtitle: 'Drama' }), await line({ title: 'Dům', subtitle: 'x'.repeat(2000) })], ['Titulní strana: Dům (podtitul: Příběh z hor) – Eva Malá', 'Titulní strana: Dům (podtitul: Drama)', `Titulní strana: Dům (podtitul: ${'x'.repeat(120)}…)`]);
  }
  {
    const t = cpuMs();
    const pa = showImportPreview('a.pdf', { ...result, meta: { title: 'Dům', author: 'x\n'.repeat(200_000) } });
    eq('#690 a hostile list of authors quickly', [pv()!.querySelector('.ip-title')!.textContent!.length < 2000, cpuMs() - t < 2000], [true, true]);
    pv()!.close();
    await pa;
  }
  {
    const say = (l: [ElementType, string][]) => summaryText({ ...result, blocks: l.map(([type, text], i) => ({ id: `c${i}`, type, text })) });
    const talk = (who: string): [ElementType, string][] => [['character', who], ['parenthetical', '(tiše)'], ['dialogue', 'Ahoj.']];
    eq('#697 the preview counts the characters, not their lines, and names the notes in brackets', say([['scene', 'INT. A'], ...talk('PETR'), ...talk('PETR (V.O.)'), ...talk('JANA'), ...talk("Petr (CONT'D)"), ['character', 'ŽOFIE'], ['character', 'ŽOFIE'.normalize('NFD')]]), '1 scéna · 3 postavy · 4 poznámky v závorce · 4 repliky');
    eq('#697 … a line of a name still empty is none', say([['character', ''], ['action', 'Jde.']]), '1 akce');
    const t = cpuMs();
    say([['character', '('.repeat(300_000)]]);
    eq('#697 … a hostile name quickly', cpuMs() - t < 2000, true);
  }
  const p5 = showImportPreview('a.fountain', { ...result, scriptNotes: [{ blockId: 'b1', text: 'x' }] });
  eq('import preview: Fountain notes as before', noteLab().textContent, 'Importovat poznámky [[ ]]: 1 jako ScriptNotes na okraji');
  pv()!.close();
  await p5;
}
{
  const p = promptText('Titulek', 'Název', '   ', 'Uložit');
  dlg()!.querySelector('form')!.requestSubmit(dlg()!.querySelector<HTMLButtonElement>('.btn.primary')!);
  dlg()?.close();
  await settle(10);
  eq('confirming only spaces gives null', [await p, dlg()], [null, null]);
}

{
  // #584: a choice that does nothing first (focused, Enter, Esc) and no „Zrušit“
  const make = () => chooseAction('Zavřít?', 'Text', [{ value: 'keep', label: 'Nechat otevřený' }, { value: 'close', label: 'Zavřít a odhlásit' }], null);
  const p = make();
  eq('choice without „Zrušit“: the safe one is the default', [buttons(), document.activeElement?.textContent], [[['Zavřít a odhlásit', 'btn'], ['Nechat otevřený', 'btn primary']], 'Nechat otevřený']);
  dlg()!.close(); // Esc
  await settle(10);
  const q = make();
  dlg()!.querySelector('form')!.requestSubmit(dlg()!.querySelector<HTMLButtonElement>('.btn:not(.primary)')!);
  dlg()?.close();
  await settle(10);
  eq('Esc = nothing chosen, the other one only when pressed', [await p, await q], [null, 'close']);
}

// #598: the question is read as the dialog opens (the focus goes to a button, past it).
{
  const done = chooseAction('Zavřít projekt?', 'Úpravy se ztratí.', [{ value: 'keep', label: 'Nechat' }]);
  const d = document.querySelector<HTMLDialogElement>('.choose-dialog')!;
  eq('#598 a question: named by its title, described by its text', [d.getAttribute('aria-label'), document.getElementById(d.getAttribute('aria-describedby') ?? '')?.textContent], ['Zavřít projekt?', 'Úpravy se ztratí.']);
  d.close();
  await done;
  const text = promptText('Přejmenovat', 'Název', 'x', 'Uložit');
  const t = document.querySelector<HTMLDialogElement>('.prompt-dialog')!;
  eq('#598 a text prompt: named by its title', t.getAttribute('aria-label'), 'Přejmenovat');
  t.close();
  await text;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
