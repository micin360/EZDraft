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

function setup() {
  const q: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  q.bible.entities.push(
    { id: 'e1', kind: 'character', name: 'HANA', description: 'Archivářka.', category: '', aliases: [], images: [], updatedAt: 1 } as never,
    { id: 'e2', kind: 'character', name: 'HANKA', description: '', category: '', aliases: ['HANIČKA'], images: [IMG], updatedAt: 1 } as never,
  );
  const root = document.createElement('div');
  document.body.append(root);
  let changes = 0;
  const bv = new BibleView(root, { project: () => q, scenes: () => getScenes(q.blocks, q.sceneLock), change: () => changes++, openScene: () => undefined, readOnly: () => false });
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
