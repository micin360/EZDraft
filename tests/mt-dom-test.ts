// Machine translation in the Překlad workspace (#360, D-196) against a fake app (no network, a made-up key):
// the web explains it is in the Windows app and sends nothing; the desktop asks for the service and the key
// (into the keychain, never to the translation command), then a dialog with the service, the scene, the
// paragraphs and characters and the consent; the answer is one step of Zpět; the consent is remembered per
// project on this device; an error changes nothing; an answer arriving after the project became read-only
// is dropped.
import { settle } from './dom-setup';
const { TranslationView } = await import('../src/translationview');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { trMap } = await import('../src/translation');
const { MT_CONSENT_KEY, MT_PROVIDER_KEY } = await import('../src/mt');
type Project = import('../src/types').Project;
type Block = import('../src/types').Block;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const FAKE_KEY = 'fake-key-0000:fx'; // made up, never a real one
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
let project: Project = newProject([
  B('s1', 'scene', 'INT. KUCHYNĚ - DEN'),
  B('a1', 'action', 'Petr vaří.'),
  B('n1', 'note', 'pracovní poznámka'),
  B('d1', 'dialogue', 'Dobré ráno.'),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('a2', 'action', 'Tma.'),
]);
const said: string[] = [];
let readOnly = false;
let changes = 0;
const root = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, root);
const view = new TranslationView(
  root,
  {
    project: () => project,
    scenes: () => getScenes(project.blocks),
    change: () => changes++,
    status: () => {},
    readOnly: () => readOnly,
    skipped: () => {},
    say: (t) => said.push(t),
    sourceLang: () => 'cs',
    openBlock: () => {},
    exportTranslation: () => {},
    projectKey: () => 'local:test-project',
  },
  bar,
);
localStorage.setItem('aidraft.trLang', 'en');
localStorage.removeItem(MT_CONSENT_KEY);
localStorage.removeItem(MT_PROVIDER_KEY);
view.setVisible(true);

const last = () => said[said.length - 1] ?? '';
const dlg = () => document.querySelector<HTMLDialogElement>('dialog.tr-mt-dialog');
/** The confirming button; `closes` = the dialog is expected to close (a form with method=dialog does it). */
const submit = async (closes = true) => {
  const d = dlg()!;
  d.querySelector('form')!.requestSubmit(d.querySelector<HTMLButtonElement>('.btn.primary')!);
  if (closes && d.isConnected && d.open) d.close();
  await settle(50);
};
const cancel = async () => {
  dlg()!.querySelector<HTMLButtonElement>('.dlg-actions .btn:not(.primary)')!.click();
  await settle(50);
};

// ---- the web: told, nothing sent
{
  await view.machineTranslate('a1');
  eq('web: told it is in the Windows app, no dialog', [/aplikaci pro Windows/.test(last()), dlg()], [true, null]);
}

// ---- the desktop (a fake app): the keychain and the translation command
const g = globalThis as unknown as Record<string, unknown>;
const keychain = new Map<string, string>();
const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let fail: string | null = null;
let hold: Promise<void> | null = null;
g.__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: Record<string, unknown>) {
    calls.push({ cmd, args });
    if (cmd === 'secret_has') return keychain.has(args.name as string);
    if (cmd === 'secret_set') return void keychain.set(args.name as string, args.value as string);
    if (cmd === 'secret_delete') return void keychain.delete(args.name as string);
    if (cmd === 'mt_translate') {
      if (hold) await hold;
      if (fail) throw fail;
      return (args.texts as string[]).map((t) => `EN: ${t}`);
    }
    throw new Error(`unknown command ${cmd}`);
  },
};
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = g.__TAURI_INTERNALS__;

{
  const run = view.machineTranslate('a1');
  await settle(50);
  eq('no key: the service and key dialog first', [dlg()?.querySelector('h2')?.textContent, dlg()?.querySelector<HTMLInputElement>('input[type="password"]') !== null], ['Strojový překlad – služba a klíč', true]);
  await submit(false);
  eq('an empty key: the dialog stays, nothing stored', [!!dlg(), keychain.size], [true, 0]);
  dlg()!.querySelector<HTMLInputElement>('input[type="password"]')!.value = FAKE_KEY;
  await submit();
  eq('the key into the keychain (name translate)', [keychain.get('translate') === FAKE_KEY, localStorage.getItem(MT_PROVIDER_KEY)], [true, 'deepl']);
  const text = dlg()?.textContent ?? '';
  eq('then the dialog: the service, the scene, paragraphs and characters, the consent', [/DeepL/.test(text), /3 odstavce/.test(text), /scéna 1/.test(text), /Souhlas/.test(text), dlg()?.querySelector('.btn.primary')?.textContent], [true, true, true, true, 'Souhlasím a přeložit']);
  await submit();
  await run;
  const mt = calls.filter((c) => c.cmd === 'mt_translate');
  eq('one call: the service, its languages and the scene’s texts (no notes)', mt.map((c) => [c.args.provider, c.args.source, c.args.target, c.args.texts]), [['deepl', 'CS', 'EN-US', ['INT. KUCHYNĚ - DEN', 'Petr vaří.', 'Dobré ráno.']]]);
  eq('the key never goes to the translation command', JSON.stringify(mt).includes(FAKE_KEY), false);
  eq('translated, the other scene untouched', [trMap(project, 'en').get('d1')?.text, trMap(project, 'en').has('a2'), trMap(project, 'en').has('n1')], ['EN: Dobré ráno.', false, false]);
  eq('said what happened and how to undo', /Strojově přeloženo 3 odstavce.*Zpět/.test(last()), true);
  eq('the consent remembered for this project (device only, not in the project)', [localStorage.getItem(MT_CONSENT_KEY)?.includes('deepl:local:test-project'), JSON.stringify(project).includes('consent')], [true, false]);
  view.undo();
  eq('one Zpět takes back the whole scene', trMap(project, 'en').size, 0);
  view.redo();
  eq('Znovu brings it back', trMap(project, 'en').size, 3);
}

// ---- the next time: no consent paragraph, still the dialog; „Zrušit“ sends nothing
{
  const before = calls.length;
  const run = view.machineTranslate('a2');
  await settle(50);
  const text = dlg()?.textContent ?? '';
  eq('consented before: the short dialog for scene 2', [/Souhlas:/.test(text), /scéna 2/.test(text), dlg()?.querySelector('.btn.primary')?.textContent], [false, true, 'Přeložit']);
  await cancel();
  await run;
  eq('Zrušit: nothing sent', calls.slice(before).some((c) => c.cmd === 'mt_translate'), false);
}

// ---- „přepsat i hotové“, an error, read-only meanwhile
{
  const run = view.machineTranslate('a1');
  await settle(50);
  eq('everything in scene 1 translated: the overwrite choice offered', !!dlg()?.querySelector('input[type="checkbox"]'), true);
  await submit(false);
  eq('nothing new to send without it: the dialog stays', !!dlg(), true);
  const ow = dlg()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  ow.checked = true;
  ow.dispatchEvent(new Event('change'));
  fail = 'quota';
  await submit();
  await run;
  eq('an error: told (Czech, what to do), nothing changed', [/limit/.test(last()), trMap(project, 'en').get('a1')?.text], [true, 'EN: Petr vaří.']);
  fail = null;
  let release = () => {};
  hold = new Promise<void>((r) => (release = r));
  const run2 = view.machineTranslate('a2');
  await settle(50);
  await submit();
  readOnly = true;
  release();
  hold = null;
  await run2;
  eq('read-only meanwhile: the answer dropped', [/jen pro čtení/.test(last()), trMap(project, 'en').has('a2')], [true, false]);
  readOnly = false;
}

// ---- the key dialog: Enter never deletes the key; „Smazat klíč“ does
{
  const p = view.mtSetup();
  await settle(50);
  const form = dlg()!.querySelector('form')!;
  eq('the default (first submit) button is Uložit, never the deletion', [...form.querySelectorAll('button')].find((b) => b.type === 'submit')?.textContent, 'Uložit');
  dlg()!.querySelector<HTMLButtonElement>('.btn.danger')!.click();
  await settle(50);
  await p;
  eq('Smazat klíč: out of the keychain', keychain.has('translate'), false);
}

// ---- another project while waiting: the answer dropped
{
  keychain.set('translate', FAKE_KEY);
  let release = () => {};
  hold = new Promise<void>((r) => (release = r));
  const run = view.machineTranslate('a2');
  await settle(50);
  await submit();
  project = newProject([B('x1', 'action', 'Jiný projekt.')]);
  view.load();
  release();
  hold = null;
  await run;
  eq('another project meanwhile: nothing applied', [/jiný projekt/.test(last()), trMap(project, 'en').size], [true, 0]);
}

delete g.__TAURI_INTERNALS__;
delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
localStorage.removeItem(MT_CONSENT_KEY);
localStorage.removeItem(MT_PROVIDER_KEY);
localStorage.removeItem('aidraft.trLang');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
