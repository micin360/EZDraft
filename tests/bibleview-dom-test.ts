// The Bible's detail in a DOM (#522): an entity changed while its detail is open (a merge of duplicates, a
// colleague) is shown as it is now – the names in the script and the images merged in – without a click
// elsewhere and back; what is being edited there stays, and a save writes only it.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { BibleView } = await import('../src/bibleview');
const { newProject } = await import('../src/types');
const { mergeEntities } = await import('../src/breakdowntags');
const { getScenes } = await import('../src/scenes');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const IMG = 'data:image/png;base64,iVBORw0KGgo=';

/** Read-only now (a collaborator's role, another window). */
let ro = false;

function setup() {
  const q: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  q.bible.entities.push(
    { id: 'e1', kind: 'character', name: 'HANA', description: 'Archivářka.', category: '', aliases: [], images: [], updatedAt: 1 } as never,
    { id: 'e2', kind: 'character', name: 'HANKA', description: '', category: '', aliases: ['HANIČKA'], images: [IMG], updatedAt: 1 } as never,
  );
  const root = document.createElement('div');
  document.body.append(root);
  let changes = 0;
  const bv = new BibleView(root, { project: () => q, scenes: () => getScenes(q.blocks, q.sceneLock), change: () => changes++, openScene: () => undefined, readOnly: () => ro });
  bv.setVisible(true);
  const detail = () => root.querySelector<HTMLElement>('.bible-detail')!;
  const input = (label: string) => [...detail().querySelectorAll<HTMLLabelElement>('label.bible-field')].find((l) => l.querySelector('span')?.textContent === label)!.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!;
  const images = () => [...detail().querySelectorAll<HTMLImageElement>('.bible-gallery img')].map((i) => i.getAttribute('src'));
  return { q, root, bv, detail, input, images, changes: () => changes };
}

{
  // Opened, then merged elsewhere (the Scene Breakdown's „Sloučit“) and the view refreshed.
  const t = setup();
  await t.bv.focus('e1');
  eq('opened: no names in the script, no image', [t.input('Jména ve scénáři (aliasy)').value, t.images()], ['', []]);
  eq('merged', mergeEntities(t.q, 'e1', 'e2'), true);
  t.bv.refresh();
  await settle();
  eq('#522: after the merge the names in the script and the image are shown at once', [t.input('Jména ve scénáři (aliasy)').value, t.images()], ['HANKA, HANIČKA', [IMG]]);
  eq('…nothing to save (the detail is the entity as it is)', t.bv.isDirty(), false);
  // The merged images are the draft's own copy: removing one is an edit to save.
  t.detail().querySelector<HTMLButtonElement>('.bible-thumb-btn.del')!.click();
  eq('removing the merged image: unsaved, gone from the detail', [t.bv.isDirty(), t.images()], [true, []]);
  t.bv.save();
  eq('…saved: the entity has no image', t.q.bible.entities.find((x) => x.id === 'e1')!.images, []);
  t.root.remove();
}

{
  // Being edited: the edited field stays, the others follow the entity; a save writes only the edit.
  const t = setup();
  await t.bv.focus('e1');
  const desc = t.input('Popis');
  desc.value = 'Archivářka v Brně.';
  desc.dispatchEvent(new Event('input'));
  eq('edited: unsaved', t.bv.isDirty(), true);
  mergeEntities(t.q, 'e1', 'e2');
  t.bv.refresh();
  await settle();
  eq('the edit stays, the merged names and image shown', [t.input('Popis').value, t.input('Jména ve scénáři (aliasy)').value, t.images()], ['Archivářka v Brně.', 'HANKA, HANIČKA', [IMG]]);
  eq('…still unsaved', t.bv.isDirty(), true);
  t.bv.save();
  const e = t.q.bible.entities.find((x) => x.id === 'e1')!;
  eq('saved: the edit written, the merged names and image kept', [e.description, e.aliases, e.images, t.changes()], ['Archivářka v Brně.', ['HANKA', 'HANIČKA'], [IMG], 1]);
  t.root.remove();
}

{
  // An edit the entity meanwhile got by itself is nothing to save.
  const t = setup();
  await t.bv.focus('e1');
  const name = t.input('Jméno');
  name.value = 'HANA NOVÁ';
  name.dispatchEvent(new Event('input'));
  t.q.bible.entities.find((x) => x.id === 'e1')!.name = 'HANA NOVÁ';
  t.bv.refresh();
  await settle();
  eq('the same value from elsewhere: nothing left to save', [t.input('Jméno').value, t.bv.isDirty()], ['HANA NOVÁ', false]);
  t.root.remove();
}

{
  // #584 (D-204): the project is being closed without asking – what can be saved is, an empty name and a wrong rate go back.
  const t = setup();
  const type = (label: string, v: string) => {
    const el = t.input(label);
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await t.bv.focus('e1');
  type('Jméno', '');
  type('Jména ve scénáři (aliasy)', 'HANIČKA');
  t.bv.finish();
  eq('finish: an empty name goes back, the rest is kept', [t.q.bible.entities[0].name, t.q.bible.entities[0].aliases, t.changes()], ['HANA', ['HANIČKA'], 1]);
  t.root.remove();
}

// ---- #655: leaving an entry with unsaved edits – „Uložit“, „Zahodit“, „Zrušit“ (stay)
{
  const alerts: string[] = [];
  window.alert = (m?: string) => void alerts.push(String(m));
  window.confirm = () => {
    throw new Error('the browser’s own question (OK / Zrušit) is never used here');
  };
  const dlgs = () => [...document.querySelectorAll<HTMLDialogElement>('.choose-dialog')];
  const press = async (label: string) => {
    const d = dlgs()[0];
    const b = [...d.querySelectorAll('button')].find((x) => x.textContent === label)!;
    d.querySelector('form')!.requestSubmit(b);
    if (d.open) d.close();
    await settle();
  };
  const esc = async () => {
    dlgs()[0].close();
    await settle();
  };
  /** The name being written, the caret in its middle, then the click on another entry (the focus goes to its button). */
  const writing = async (value = 'HANA B') => {
    const t = setup();
    await t.bv.focus('e1');
    await settle(20); // (the list's entry takes the focus in the next frame)
    const name = t.input('Jméno') as HTMLInputElement;
    name.focus();
    name.value = value;
    name.dispatchEvent(new Event('input', { bubbles: true }));
    name.setSelectionRange(2, 3);
    const other = () => t.root.querySelector<HTMLButtonElement>('.bible-item[data-id="e2"]')!;
    const leave = async () => {
      other().focus();
      other().click();
      await settle();
    };
    const selected = () => t.root.querySelector<HTMLElement>('.bible-item.selected')?.dataset.id;
    const at = () => {
      const a = document.activeElement as HTMLInputElement;
      return [a === t.input('Jméno'), a.selectionStart, a.selectionEnd];
    };
    const saved = () => t.q.bible.entities.find((x) => x.id === 'e1')?.name;
    return { ...t, name, other, leave, selected, at, saved };
  };

  {
    const t = await writing();
    await t.leave();
    eq('#655 asked in the app’s dialog with three choices', [dlgs().length, [...dlgs()[0].querySelectorAll('button')].map((b) => b.textContent)], [1, ['Zrušit', 'Zahodit', 'Uložit']]);
    eq('… „Zahodit“ is not the default', [document.activeElement?.textContent, dlgs()[0].querySelector('.primary')?.textContent], ['Uložit', 'Uložit']);
    await press('Zrušit');
    eq('#655 „Zrušit“: the same entry, the text, unsaved, the caret where it was', [dlgs().length, t.selected(), t.input('Jméno').value, t.bv.isDirty(), t.saved(), t.at()], [0, 'e1', 'HANA B', true, 'HANA', [true, 2, 3]]);
    eq('… the very field written in (never drawn again)', t.input('Jméno') === t.name, true);
    await t.leave();
    await esc();
    eq('#655 Esc: the same', [t.selected(), t.input('Jméno').value, t.bv.isDirty(), t.at()], ['e1', 'HANA B', true, [true, 2, 3]]);
    // Written on and saved: the draft still lives.
    t.input('Jméno').value = 'HANA C';
    t.input('Jméno').dispatchEvent(new Event('input', { bubbles: true }));
    await t.leave();
    await press('Uložit');
    eq('#655 „Uložit“: saved, the other entry shown', [t.saved(), t.selected(), t.bv.isDirty()], ['HANA C', 'e2', false]);
    t.root.remove();
  }
  {
    const t = await writing();
    await t.leave();
    await press('Zahodit');
    eq('#655 „Zahodit“: not saved, the other entry shown', [t.saved(), t.selected(), t.bv.isDirty(), t.changes()], ['HANA', 'e2', false, 0]);
    t.root.remove();
  }
  {
    // Another project, the window, a tab, a new entry: every way out asks the same; „Zrušit“ stays.
    const t = await writing();
    const ways: [string, () => unknown][] = [
      ['a tab', () => t.root.querySelectorAll<HTMLButtonElement>('.bible-tab')[1].click()],
      ['a new entry', () => t.root.querySelector<HTMLButtonElement>('.bible-tools .btn.primary')!.click()],
      ['„Ukázat v“', () => void t.bv.focus('e2')],
      ['another project / the window', () => void t.bv.confirmLeave()],
    ];
    for (const [name, go] of ways) {
      go();
      await settle();
      const asked = dlgs().length;
      await press('Zrušit');
      eq(`#655 ${name}: asked once, „Zrušit“ stays`, [asked, t.selected(), t.input('Jméno').value, t.bv.isDirty(), t.q.bible.entities.length, t.at()], [1, 'e1', 'HANA B', true, 2, [true, 2, 3]]);
    }
    t.root.remove();
  }
  {
    // A second way out while the question is open: nothing leaves, no second question.
    const t = await writing();
    const first = t.bv.confirmLeave();
    const second = await t.bv.confirmLeave();
    eq('#655 a second way out while asked: refused, one question', [second, dlgs().length, t.bv.isDirty()], [false, 1, true]);
    await press('Zahodit');
    eq('… the first one decides', [await first, t.saved()], [true, 'HANA']);
    // What followed was given up (the opening failed): the entry shown takes edits as before.
    eq('… the thrown away text is off the screen at once', t.input('Jméno').value, 'HANA');
    const type = (v: string) => {
      t.input('Jméno').value = v;
      t.input('Jméno').dispatchEvent(new Event('input', { bubbles: true }));
    };
    type('HANA D');
    eq('… what is written after it counts as unsaved', t.bv.isDirty(), true);
    t.bv.discard();
    eq('#655 nothing unsaved: left without a question', [await t.bv.confirmLeave(), dlgs().length], [true, 0]);
    type('HANA E');
    eq('… given up too: what is written then is not lost', t.bv.isDirty(), true);
    t.root.remove();
  }
  {
    // A collaborator's change while the question is open: shown after it, the written text stays; a save keeps both.
    const t = await writing();
    await t.leave();
    t.q.bible.entities[0].description = 'Od kolegy.';
    t.bv.refresh();
    await press('Zrušit');
    eq('#655 a collaborator’s change meanwhile: the text and the caret stay', [t.input('Jméno').value, t.at(), t.bv.isDirty()], ['HANA B', [true, 2, 3], true]);
    await t.leave();
    t.q.bible.entities[1].name = 'HANKA OD KOLEGY';
    t.bv.refresh();
    await press('Zrušit');
    eq('… what came is drawn after „Zrušit“', t.other().textContent?.includes('HANKA OD KOLEGY'), true);
    await t.leave();
    t.q.bible.entities[0].category = 'Hlavní';
    t.bv.refresh();
    await press('Uložit');
    eq('… the list shows it', t.root.querySelector('.bible-item[data-id="e1"]')?.textContent?.includes('Hlavní'), true);
    eq('… saved with it: both there', [t.saved(), t.q.bible.entities[0].description, t.q.bible.entities[0].category], ['HANA B', 'Od kolegy.', 'Hlavní']);
    t.root.remove();
  }
  {
    // Its field drawn again before the question (a change while the file to open was chosen): still back in it.
    const t = await writing();
    t.other().focus();
    t.bv.refresh();
    eq('(the field is another one now)', [t.name.isConnected, t.input('Jméno').value], [false, 'HANA B']);
    const p = t.bv.confirmLeave();
    await press('Zrušit');
    eq('#655 the field drawn again meanwhile: the caret in the new one', [await p, t.at()], [false, [true, 2, 3]]);
    t.root.remove();
  }
  {
    // The save refused: an empty name, a rate that is no number, read-only – stays and says why.
    const t = await writing(' ');
    await t.leave();
    await press('Uložit');
    eq('#655 an empty name: stays, said why', [t.selected(), t.bv.isDirty(), alerts.splice(0), document.activeElement === t.input('Jméno')], ['e1', true, ['Jméno nesmí být prázdné.'], true]);
    t.input('Jméno').value = 'HANA F';
    t.input('Jméno').dispatchEvent(new Event('input', { bubbles: true }));
    await t.leave();
    ro = true;
    await press('Uložit');
    eq('#655 read-only meanwhile: nothing written, said why, the text stays', [t.selected(), t.saved(), alerts.splice(0).length, t.input('Jméno').value, t.bv.isDirty()], ['e1', 'HANA', 1, 'HANA F', true]);
    // The field left: the edits stay to be copied, never dropped; then thrown away, or saved once it may be.
    t.other().focus();
    t.bv.refresh();
    const f = t.input('Jméno') as HTMLInputElement;
    const bar = () => [...t.detail().querySelectorAll<HTMLButtonElement>('.bible-savebar button')].map((b) => [b.textContent, b.disabled]);
    eq('#655 read-only, the field left: the text is there to be copied', [f.value, f.disabled, f.readOnly, bar()], ['HANA F', false, true, [['Zrušit změny', false], ['Uložit', true]]]);
    t.bv.save();
    eq('#655 read-only: Ctrl+S writes nothing, says why', [t.saved(), alerts.splice(0).length, t.bv.isDirty()], ['HANA', 1, true]);
    ro = false;
    t.bv.refresh();
    eq('… editable again: still there', [t.input('Jméno').value, (t.input('Jméno') as HTMLInputElement).readOnly, bar()[1]], ['HANA F', false, ['Uložit', false]]);
    t.bv.save();
    eq('… saved', t.saved(), 'HANA F');
    t.root.remove();
  }
  {
    // Read-only begins and ends with the caret in the field: it follows, the text and the caret stay.
    const t = await writing();
    ro = true;
    t.bv.refresh();
    const f = () => t.input('Jméno') as HTMLInputElement;
    eq('#655 read-only under the caret: to be copied, the caret stays', [f().value, f().readOnly, t.at()], ['HANA B', true, [true, 2, 3]]);
    // A collaborator's edit of the same field never takes it away.
    t.q.bible.entities[0].name = 'OD KOLEGY';
    t.bv.refresh();
    eq('#655 … nor does a collaborator’s edit of the same field', [f().value, t.bv.isDirty()], ['HANA B', true]);
    ro = false;
    t.bv.refresh();
    eq('… and back', [f().value, f().readOnly, t.at()], ['HANA B', false, [true, 2, 3]]);
    // The same drawn again, entered again.
    t.other().focus();
    t.bv.refresh();
    t.q.bible.entities[0].name = 'ZASE KOLEGA';
    t.bv.refresh();
    f().focus();
    t.bv.refresh();
    eq('#655 an edited field entered after a collaborator’s edit: the edit stays', [f().value, t.bv.isDirty()], ['HANA B', true]);
    t.root.remove();
  }
  {
    // A collaborator gives the entry another kind: the tab follows, the edits stay.
    const t = await writing();
    t.other().focus();
    t.q.bible.entities[0].kind = 'prop';
    t.bv.refresh();
    eq('#655 another kind meanwhile: the edits stay on the screen', [t.input('Jméno')?.value, t.bv.isDirty(), t.root.querySelector('.bible-tab[aria-selected="true"]')?.textContent?.endsWith('(1)')], ['HANA B', true, true]);
    t.root.remove();
  }
  {
    // The kind changed while the caret only stood in the field, written then, and the detail drawn by itself.
    const t = await writing('HANA');
    t.q.bible.entities[0].kind = 'prop';
    t.bv.refresh();
    t.name.value = 'HANA P';
    t.name.dispatchEvent(new Event('input', { bubbles: true }));
    (t.bv as unknown as { renderDetail(): void }).renderDetail();
    eq('#655 another kind, written after it: the edits stay', [t.input('Jméno')?.value, t.bv.isDirty(), t.selected()], ['HANA P', true, 'e1']);
    t.root.remove();
  }
  {
    // The same while the Bible is hidden.
    const t = await writing();
    t.bv.setVisible(false);
    t.q.bible.entities[0].kind = 'prop';
    t.bv.refresh();
    t.bv.setVisible(true);
    eq('#655 another kind while hidden: the edits stay', [t.input('Jméno')?.value, t.bv.isDirty(), t.selected()], ['HANA B', true, 'e1']);
    t.root.remove();
  }
  {
    // An edit put back by hand after a collaborator's change of the field: entered again, it shows theirs.
    const t = await writing();
    t.q.bible.entities[0].name = 'OD KOLEGY';
    t.bv.refresh();
    t.name.value = 'HANA';
    t.name.dispatchEvent(new Event('input', { bubbles: true }));
    t.input('Popis').focus();
    t.name.focus();
    eq('#655 an edit put back: the collaborator’s text is shown on entry', [t.name.isConnected, t.name.value, t.bv.isDirty()], [true, 'OD KOLEGY', false]);
    t.root.remove();
  }
  {
    // The same in a field drawn again with the edit in it.
    const t = await writing();
    t.other().focus();
    t.bv.refresh();
    const name = t.input('Jméno') as HTMLInputElement;
    name.focus();
    t.q.bible.entities[0].name = 'OD KOLEGY';
    t.bv.refresh();
    name.value = 'HANA';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    t.input('Popis').focus();
    name.focus();
    eq('#655 an edit put back in a field drawn again: the collaborator’s text is shown on entry', [name !== t.name, name.isConnected, name.value, t.bv.isDirty()], [true, true, 'OD KOLEGY', false]);
    t.root.remove();
  }
  {
    // A rate that is no number: the focus in it, not in the field written in last.
    const t = await writing();
    const rate = t.detail().querySelector<HTMLInputElement>('input[name="dayRate"]')!;
    rate.value = 'moc';
    rate.dispatchEvent(new Event('input', { bubbles: true }));
    await t.leave();
    await press('Uložit');
    eq('#655 a wrong rate: stays, the focus in it', [t.selected(), alerts.splice(0).length, (document.activeElement as HTMLInputElement).name], ['e1', 1, 'dayRate']);
    t.root.remove();
  }
  {
    // Read-only while the question of „+ Nová postava“ was open: none is made.
    const t = await writing();
    t.root.querySelector<HTMLButtonElement>('.bible-tools .btn.primary')!.click();
    await settle();
    ro = true;
    await press('Zahodit');
    eq('#655 read-only meanwhile: no new entry', t.q.bible.entities.length, 2);
    ro = false;
    t.root.remove();
  }
  {
    // A name from the script offered to the Bible, added by a collaborator while asked: not twice.
    const t = await writing();
    t.q.blocks.push({ id: 'c1', type: 'character', text: 'PETR' }, { id: 'd1', type: 'dialogue', text: 'Ahoj.' });
    t.bv.refresh();
    const chip = [...t.root.querySelectorAll<HTMLButtonElement>('.bible-chip.add')].find((b) => b.textContent === '+ PETR')!;
    chip.click();
    await settle();
    t.q.bible.entities.push({ id: 'e3', kind: 'character', name: 'Petr', description: '', category: '', aliases: ['PETR'], images: [], updatedAt: 1 } as never);
    await press('Zahodit');
    eq('#655 added by a collaborator meanwhile: not twice', t.q.bible.entities.map((x) => x.id), ['e1', 'e2', 'e3']);
    t.root.remove();
  }
  {
    // The project closed by itself while asked (its account signed out, D-204): saved, the question is gone.
    const t = await writing();
    const p = t.bv.confirmLeave();
    dlgs()[0].close();
    t.bv.finish();
    eq('#655 the project closed while asked: its text saved, that way out ends', [await p, t.saved(), dlgs().length], [false, 'HANA B', 0]);
    t.name.value = 'HANA G';
    await t.bv.focus('e1');
    t.input('Jméno').value = 'HANA G';
    t.input('Jméno').dispatchEvent(new Event('input', { bubbles: true }));
    const p2 = t.bv.confirmLeave();
    const d = dlgs()[0];
    d.querySelector('form')!.requestSubmit(d.querySelector<HTMLButtonElement>('.primary')!);
    if (d.open) d.close();
    t.bv.finish();
    eq('… also just after „Uložit“: saved, that way out ends', [await p2, t.saved()], [false, 'HANA G']);
    t.root.remove();
  }
  for (const same of [true, false]) {
    // #767: the same project loaded again (another object) without the entry being edited: its text is kept
    const t = await writing();
    const kept: unknown[] = [];
    const next = JSON.parse(JSON.stringify(t.q)) as typeof t.q;
    next.bible.entities.shift();
    const h = (t.bv as unknown as { host: { lost?: unknown; project: unknown } }).host;
    h.lost = (...a: unknown[]) => void kept.push(a[3]);
    h.project = () => next;
    if (same) t.bv.loadedAgain(t.q);
    t.name.blur();
    alerts.length = 0;
    t.bv.refresh();
    await settle(20);
    eq(`#775 ${same ? 'loaded again: nothing said' : 'another project without the entry: said'}`, alerts.filter((a) => a.startsWith('Mezitím se otevřel jiný projekt')).length, same ? 0 : 1);
    eq(`#767 ${same ? 'loaded again without the entry: its edited text is kept in the conflicts' : 'another project: nothing of this one goes into it'}`, kept, same ? ['HANA B'] : []);
    t.root.remove();
  }
  for (const way of ['the button', 'leaving', 'loaded again'] as const) {
    // #775: another project with an entry of the same id (a copy of the file): the text is never written into it
    const t = await writing();
    const next = JSON.parse(JSON.stringify(t.q)) as typeof t.q;
    const was = next.bible.entities[0].name;
    (t.bv as unknown as { host: { project: unknown } }).host.project = () => next;
    if (way === 'loaded again') t.bv.loadedAgain(t.q);
    t.bv.refresh();
    if (way === 'leaving') {
      const p = t.bv.confirmLeave();
      await press('Uložit');
      await p;
    } else t.bv.save();
    await settle(20);
    const same = way === 'loaded again';
    eq(`#775 written in another project (${way}): ${same ? 'the same project, saved' : 'not saved into this one, still shown'}`, [next.bible.entities[0].name, t.input('Jméno').value, t.saved() === 'HANA B'], [same ? 'HANA B' : was, 'HANA B', false]);
    t.root.remove();
  }
  {
    // Deleted by a collaborator while asked.
    for (const answer of ['Uložit', 'Zrušit'] as const) {
      const t = await writing();
      const kept: unknown[] = [];
      (t.bv as unknown as { host: { lost?: unknown } }).host.lost = (...a: unknown[]) => void kept.push(a[3]);
      await t.leave();
      t.q.bible.entities.shift();
      t.bv.refresh();
      await press(answer);
      if (answer === 'Zrušit') {
        eq('#655 deleted meanwhile, „Zrušit“: the text stays under the caret', [t.name.isConnected, t.name.value, kept], [true, 'HANA B', []]);
        t.name.blur();
        t.bv.refresh();
        await settle();
      }
      eq(`#655 deleted meanwhile, „${answer}“: its text is kept in the conflicts`, kept, ['HANA B']);
      t.root.remove();
    }
  }
  {
    // From the Projects page: the focus stays there, never in a field under it.
    const t = await writing();
    const card = document.createElement('button');
    document.body.append(card);
    document.body.classList.add('hub-open');
    card.focus();
    const p = t.bv.confirmLeave();
    await press('Zrušit');
    if (document.activeElement === document.body) card.focus(); // (the browser gives it back as the dialog closes)
    eq('#655 from the Projects: stays, the focus not under them', [await p, document.activeElement === t.input('Jméno'), t.input('Jméno').value], [false, false, 'HANA B']);
    document.body.classList.remove('hub-open');
    card.remove();
    t.root.remove();
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
