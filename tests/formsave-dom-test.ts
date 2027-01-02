// Forms that write only once confirmed (#688, D-243): a collaborator changed the same field while the form was open.
// The Bible entry and the title page on two devices (two real engines, D-198), then the other forms of the kind:
// the texts of both stay, a short value is the one saved last and the other is among the conflicts, never silently.
import { settle } from './dom-setup';
import * as Y from 'yjs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _d = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
(window as unknown as { alert(m: string): void }).alert = () => {}; // (a name that can't be saved is said)
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { applySharedConflicts, keepOverwritten, placeValue, resolveConflict, viewConflict } = await import('../src/conflicts');
const { shownVersion } = await import('../src/conflictwords');
const { onClash } = await import('../src/livefield');
const { onWrote } = await import('../src/writingplace');
const { BibleView } = await import('../src/bibleview');
const { TitlePageView } = await import('../src/titlepageview');
const { applyMetaStep, metaStep } = await import('../src/titlepage');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;
type MetaStep = import('../src/titlepage').MetaStep;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const open = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.place!.field, c.kept, c.other]);
const rec = (p: Project, field: string) => p.mergeConflicts!.find((c) => c.state === 'open' && c.place!.field === field)!;
const IMG = (n: number) => `data:image/png;base64,iVBORw0KGgo${n}`;
/** As main.ts: a place = a record, without one only said. */
const said: string[] = [];
const sink = (p: () => Project) =>
  onClash({
    value: (place) => placeValue(p(), place),
    keep: (c) => {
      if (!c.place) said.push(c.other);
      else keepOverwritten(p(), c.place, c.kept, c.other, c.instead);
    },
  });

/** Two devices with one shared project; `edit` on A arrives at B (controller.ts: own edits go first). */
const pair = (init: (p: Project) => void) => {
  const make = (client: number) => {
    const e = new SyncEngine();
    e.doc.clientID = client;
    watchOverwrites(e, [REMOTE_ORIGIN]);
    return e;
  };
  const pa = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  init(pa);
  const [a, b] = [make(1), make(2)];
  a.seed(pa);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE_ORIGIN);
  const t = {
    a: pa,
    b: clone(b.read(newProject([]))),
    shown: () => {},
    edit(f: (p: Project) => void) {
      f(t.a);
      a.pushData(t.a);
      b.pushData(t.b);
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)), REMOTE_ORIGIN);
      const next = b.read(t.b);
      [t.b.bible, t.b.meta, t.b.pageSize] = [next.bible, next.meta, next.pageSize];
      applySharedConflicts(t.b, next);
      t.shown();
    },
    /** What B has sent back to A. */
    back() {
      b.pushData(t.b);
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)), REMOTE_ORIGIN);
      const next = a.read(t.a);
      [t.a.bible, t.a.meta] = [next.bible, next.meta];
      applySharedConflicts(t.a, next);
      return t.a;
    },
  };
  sink(() => t.b);
  return t;
};

// ---- Project Bible
const bible = async () => {
  const t = pair((p) => p.bible.entities.push({ id: 'e1', kind: 'character', name: 'HANA', description: 'Hana je archivářka v Brně.', category: 'Vedlejší', aliases: ['HANKA', 'HANIČKA'], images: [IMG(0)], dayRate: 1000, updatedAt: 1 } as never));
  const root = document.body.appendChild(document.createElement('div'));
  const view = new BibleView(root, { project: () => t.b, scenes: () => getScenes(t.b.blocks), change: () => {}, openScene: () => {}, readOnly: () => false });
  t.shown = () => view.refresh();
  view.setVisible(true);
  await view.focus('e1');
  const input = (f: string) => root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`.bible-detail [data-field="${f}"]`)!;
  const type = (f: string, v: string) => {
    const el = input(f);
    el.focus();
    el.value = v;
    if (!(el instanceof HTMLSelectElement)) el.setSelectionRange(v.length, v.length);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return el;
  };
  const e = (p = t.b) => p.bible.entities.find((x) => x.id === 'e1')!;
  return { t, view, root, input, type, e, a: (f: (x: ReturnType<typeof e>) => void) => t.edit((p) => f(e(p))) };
};
const SAVES: [string, (x: Awaited<ReturnType<typeof bible>>) => unknown][] = [
  ['Uložit', (x) => [...x.root.querySelectorAll<HTMLButtonElement>('.bible-savebar .btn.primary')][0].click()],
  ['Ctrl+S', (x) => x.input('description').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))],
  [
    '„Uložit změny?“',
    async (x) => {
      const done = x.view.confirmLeave();
      await settle();
      const d = document.querySelector<HTMLDialogElement>('.choose-dialog')!;
      const e = new Event('submit', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'submitter', { value: d.querySelector('button[value="save"]') });
      d.querySelector('form')!.dispatchEvent(e);
      d.close();
      await done;
    },
  ],
  ['the project closed', (x) => x.view.finish()],
];
for (const [how, save] of SAVES) {
  const x = await bible();
  const el = x.type('description', 'Hana je archivářka v Brně. Bojí se výšek.') as HTMLTextAreaElement;
  x.a((e) => (e.description = 'Starší Hana je archivářka v Brně.'));
  eq(`Bible, ${how}: the collaborator's words show in the field written in, the caret in its place`, [el.value, el.selectionStart, x.view.isDirty()], ['Starší Hana je archivářka v Brně. Bojí se výšek.', 48, true]);
  await save(x);
  eq('… the texts of both, no conflict', [x.e().description, open(x.t.b), x.view.isDirty()], ['Starší Hana je archivářka v Brně. Bojí se výšek.', [], false]);
  eq('… on the other device too', x.e(x.t.back()).description, 'Starší Hana je archivářka v Brně. Bojí se výšek.');
  x.root.remove();
}
for (const inField of [true, false]) {
  const x = await bible();
  const el = x.type('description', 'Hana je archivářka v Praze.');
  if (!inField) el.blur();
  x.a((e) => (e.description = 'Hana je archivářka v Olomouci.'));
  x.a((e) => (e.description = 'Hana je archivářka v Olomouci.  '));
  x.view.save();
  eq(`Bible: the same place (${inField ? 'the caret in it' : 'the entry drawn again'}) – mine in the text, theirs among the conflicts`, [x.e().description.trim(), open(x.t.b).length, open(x.t.b)[0]?.[2]?.trim()], ['Hana je archivářka v Praze.', 1, 'Hana je archivářka v Olomouci.']);
  const c = rec(x.t.b, 'description');
  eq('… and can be used', [viewConflict(x.t.b, c).canUseOther, resolveConflict(x.t.b, c.id, 'other').ok, x.e().description.trim()], [true, true, 'Hana je archivářka v Olomouci.']);
  x.root.remove();
}
for (const inField of [true, false]) {
  const x = await bible();
  x.type('name', 'HANA NOVÁ');
  x.type('category', 'Hlavní');
  x.type('dayRate', '1 500');
  const last = x.type('aliases', 'HANKA, HANINKA');
  if (!inField) last.blur();
  x.a((e) => Object.assign(e, { name: 'HANA STARÁ', category: 'Epizodní', dayRate: 2000, aliases: ['HANKA', 'HANIČKA', 'HANČA'] }));
  x.view.save();
  const e = x.e();
  eq(`Bible, short values (${inField ? 'the caret in the entry' : 'drawn again'}): the last save holds`, [e.name, e.category, e.dayRate, e.aliases], ['HANA NOVÁ', 'Hlavní', 1500, ['HANKA', 'HANINKA', 'HANČA']]);
  eq('… theirs among the conflicts, each once', open(x.t.b).sort(), [['category', 'Hlavní', 'Epizodní'], ['dayRate', '1500', '2000'], ['name', 'HANA NOVÁ', 'HANA STARÁ']]);
  resolveConflict(x.t.b, rec(x.t.b, 'dayRate').id, 'other');
  eq('… used: a number', x.e().dayRate, 2000);
  eq('… the other device has the same', [x.e(x.t.back()).name, open(x.t.a).length], ['HANA NOVÁ', 2]);
  x.root.remove();
}
{
  const x = await bible();
  x.type('dayRate', '');
  x.a((e) => (e.dayRate = 2000));
  x.view.save();
  const c = rec(x.t.b, 'dayRate');
  eq('Bible: the rate cleared over a new one – the place is there, theirs can be used', [x.e().dayRate, viewConflict(x.t.b, c).canUseOther, resolveConflict(x.t.b, c.id, 'other').ok, x.e().dayRate], [undefined, true, true, 2000]);
  x.type('dayRate', '1 700');
  x.a((e) => delete e.dayRate);
  x.view.save();
  resolveConflict(x.t.b, rec(x.t.b, 'dayRate').id, 'other');
  eq('… and the other way: none again', 'dayRate' in x.e(), false);
  x.root.remove();
}
{
  const x = await bible();
  x.type('bd', 'extras');
  x.a((e) => Object.assign(e, { kind: 'prop', bd: 'props' }));
  x.view.save();
  eq('Bible: the breakdown category of both', [x.e().bd, x.e().kind, open(x.t.b)], ['extras', 'character', [['bd', 'extras', 'props']]]);
  resolveConflict(x.t.b, rec(x.t.b, 'bd').id, 'other');
  eq('… theirs used: the kind follows', [x.e().bd, x.e().kind], ['props', 'prop']);
  x.root.remove();
}
{
  // Only what the user has changed is written; nothing is told twice or for nothing.
  const x = await bible();
  x.type('name', 'HANA NOVÁ');
  x.a((e) => (e.name = 'HANA NOVÁ'));
  x.a((e) => Object.assign(e, { description: 'Jiný popis.', category: 'Hlavní' }));
  x.view.save();
  eq('Bible: the same value written by both, other fields theirs – no conflict', [x.e().name, x.e().description, x.e().category, open(x.t.b)], ['HANA NOVÁ', 'Jiný popis.', 'Hlavní', []]);
  x.type('name', 'HANA X');
  x.a((e) => (e.name = 'HANA Y'));
  x.view.discard();
  eq('… thrown away: theirs, no conflict', [x.e().name, x.input('name').value, open(x.t.b)], ['HANA Y', 'HANA Y', []]);
  x.root.remove();
}
{
  // A picture taken away here, one added by the collaborator, the entry drawn again meanwhile.
  const x = await bible();
  x.root.querySelector<HTMLButtonElement>('.bible-thumb-btn.del')!.click();
  x.a((e) => e.images.push(IMG(1)));
  x.a((e) => e.images.push(IMG(2)));
  x.view.save();
  eq('Bible: pictures of both', x.e().images, [IMG(1), IMG(2)]);
  x.root.remove();
}

{
  // The caret in the middle of the text, a selection made backwards.
  const x = await bible();
  const el = x.type('description', 'Hana je archivářka v Brně. Bojí se výšek.') as HTMLTextAreaElement;
  el.setSelectionRange(27, 31, 'backward');
  x.a((e) => (e.description = 'Starší Hana je archivářka v Brně.'));
  eq('Bible: a selection stays with its words', [el.value.slice(el.selectionStart, el.selectionEnd), el.selectionDirection], ['Bojí', 'backward']);
  x.type('aliases', 'HANKA, HANIČKA, HANINKA');
  x.a((e) => (e.aliases = ['HANIČKA']));
  // Under the question nothing is drawn: what comes then counts too.
  const done = x.view.confirmLeave();
  await settle();
  x.a((e) => (e.description = 'Starší Hana je hlavní archivářka v Brně.'));
  const d = document.querySelector<HTMLDialogElement>('.choose-dialog')!;
  const e = new Event('submit', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'submitter', { value: d.querySelector('button[value="save"]') });
  d.querySelector('form')!.dispatchEvent(e);
  d.close();
  await done;
  eq('Bible: changed under the question „Uložit změny?“ – both; a name taken away there is gone', [x.e().description, x.e().aliases, open(x.t.b)], ['Starší Hana je hlavní archivářka v Brně. Bojí se výšek.', ['HANIČKA', 'HANINKA'], []]);
  x.root.remove();
}
{
  // The same place changed on both sides, then another part by the collaborator; own word taken back.
  for (const back of [false, true]) {
    const x = await bible();
    const el = x.type('description', 'Hana je archivářka v Praze.');
    x.a((e) => (e.description = 'Hana je archivářka v Olomouci.'));
    x.a((e) => (e.description = 'Hana je archivářka v Olomouci. Má psa.'));
    if (back) x.type('description', el.value.replace('Praze', 'Brně'));
    x.view.save();
    if (back) eq('Bible: own word taken back after a clash – theirs stays, no conflict', [x.e().description, open(x.t.b), x.view.isDirty()], ['Hana je archivářka v Olomouci. Má psa.', [], false]);
    else eq('Bible: one record of theirs as it is now', [x.e().description, open(x.t.b)], ['Hana je archivářka v Praze. Má psa.', [['description', 'Hana je archivářka v Praze. Má psa.', 'Hana je archivářka v Olomouci. Má psa.']]]);
    x.root.remove();
  }
}
{
  // After a clash: a word of theirs deleted here on purpose stays deleted; theirs taken over by hand is no clash.
  const x = await bible();
  const el = x.type('description', 'Hana je archivářka v Praze.');
  x.a((e) => (e.description = 'Starší Hana je archivářka v Olomouci.'));
  x.type('description', el.value.replace('Starší ', ''));
  x.a((e) => (e.description = 'Starší Hana je archivářka v Olomouci. Má psa.'));
  x.view.save();
  eq('Bible: their word deleted after a clash stays deleted, one record', [x.e().description, open(x.t.b).length], ['Hana je archivářka v Praze. Má psa.', 1]);
  x.root.remove();
}
{
  const x = await bible();
  x.type('description', 'Hana je archivářka v Plzni.');
  x.a((e) => (e.description = 'Hana je archivářka v Opavě.'));
  x.type('description', 'Hana je archivářka v Opavě.');
  x.type('description', 'Hana je archivářka v Chebu.');
  x.type('dayRate', '1000');
  x.a((e) => (e.dayRate = 2000));
  x.view.save();
  eq('… theirs taken over by hand, then written on; the same rate written otherwise: no conflict', [x.e().description, x.e().dayRate, open(x.t.b)], ['Hana je archivářka v Chebu.', 2000, []]);
  x.root.remove();
}
for (const first of [true, false]) {
  // The same rate written otherwise is no edit: the collaborator's new one shows, in the field at once or once it is left (#695).
  const x = await bible();
  const el = x.type('dayRate', '1000');
  if (first) el.blur();
  x.a((e) => (e.dayRate = 2000));
  if (!first) el.blur();
  eq(`Bible: „1000“ for „1 000“, ${first ? 'left' : 'being in it'} – the collaborator's rate shows, nothing to save`, [x.input('dayRate').value.replace(/\s/g, ' '), x.view.isDirty()], ['2 000', false]);
  x.root.remove();
}
{
  // Put back to the first rate for a moment, theirs come just then: they were never seen, so they are not lost (#696).
  const x = await bible();
  x.type('dayRate', '1 0005');
  x.type('dayRate', '1 000');
  x.a((e) => (e.dayRate = 2000));
  const seen = x.input('dayRate').value;
  x.type('dayRate', '10 000');
  x.view.save();
  eq('Bible: the rate as it was for a moment while theirs came – mine saved, theirs among the conflicts', [seen, x.e().dayRate, open(x.t.b)], ['1 000', 10000, [['dayRate', '10000', '2000']]]);
  x.root.remove();
}
for (const [word, saved] of [['Chebu', 'Chebu'], ['Brně', 'Brně']]) {
  // After a clash the collaborator wrote the very same: what is written then is the user's alone.
  const x = await bible();
  x.type('description', 'Hana je archivářka v Praze.');
  x.a((e) => (e.description = 'Hana je archivářka v Olomouci.'));
  x.a((e) => (e.description = 'Hana je archivářka v Praze.'));
  x.type('description', `Hana je archivářka v ${word}.`);
  x.view.save();
  eq(`Bible: agreed after a clash, then „${word}“ – no conflict, nothing dropped`, [x.e().description, open(x.t.b)], [`Hana je archivářka v ${saved}.`, []]);
  x.root.remove();
}
{
  // Nothing of the collaborator's written over: nothing told. Both wrote the same, then the collaborator went on.
  const x = await bible();
  x.type('name', 'HANA NOVÁ');
  x.type('category', 'Hlavní');
  x.type('dayRate', '1 500');
  x.type('bd', 'extras');
  x.view.save();
  eq('Bible: own change alone is no conflict', [x.e().name, x.e().bd, open(x.t.b)], ['HANA NOVÁ', 'extras', []]);
  x.t.back();
  const el = x.type('description', 'Hana je z Brna.');
  x.a((e) => (e.description = 'Hana je z Brna.'));
  x.a((e) => (e.description = 'Hana je z Prahy.'));
  eq('Bible: the same written by both, then changed there – the field shows it', [el.value, x.view.isDirty()], ['Hana je z Prahy.', false]);
  // A category used by the other version is gone.
  keepOverwritten(x.t.b, { col: 'bible', item: 'e1', field: 'bd' }, 'extras', 'zmizela');
  eq('Bible: a category gone meanwhile is not used', [resolveConflict(x.t.b, rec(x.t.b, 'bd').id, 'other').ok, x.e().bd], [false, 'extras']);
  x.root.remove();
}
{
  // A name half written in the list is never joined with one that came; Enter saves; a field that can't be saved.
  const x = await bible();
  const el = x.type('aliases', 'HANKA, HANIČKA, HANI') as HTMLInputElement;
  x.a((e) => e.aliases.push('HANČA'));
  eq('Bible: the list written in stays as it is', el.value, 'HANKA, HANIČKA, HANI');
  x.type('aliases', `${el.value}NKA`);
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  eq('… Enter: the names of both', [x.e().aliases, x.view.isDirty()], [['HANKA', 'HANIČKA', 'HANINKA', 'HANČA'], false]);
  x.type('aliases', 'HANKA');
  x.a((e) => e.aliases.push('HANULE'));
  x.input('name').focus();
  x.view.refresh();
  eq('… left: put together in the field', (x.input('aliases') as HTMLInputElement).value, 'HANKA, HANULE');
  x.type('name', '');
  x.type('dayRate', 'abc');
  x.a((e) => Object.assign(e, { name: 'HANA STARÁ', dayRate: 2000, category: 'Hlavní' }));
  x.view.save();
  eq('Bible: an empty name is not saved, nothing lost', [x.e().name, x.e().dayRate, x.view.isDirty(), open(x.t.b)], ['HANA STARÁ', 2000, true, []]);
  x.view.finish();
  eq('… the project closed: theirs, the rest saved', [x.e().name, x.e().dayRate, x.e().aliases, x.e().category, open(x.t.b)], ['HANA STARÁ', 2000, ['HANKA', 'HANULE'], 'Hlavní', []]);
  x.root.remove();
}
{
  // Under a composition the field is not touched; what came shows when it ends.
  const x = await bible();
  const el = x.type('description', 'Hana je archivářka v Brně. ni') as HTMLTextAreaElement;
  el.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  x.a((e) => (e.description = 'Starší Hana je archivářka v Brně.'));
  eq('Bible: composing – the field is not touched', el.value, 'Hana je archivářka v Brně. ni');
  el.dispatchEvent(new Event('compositionend', { bubbles: true }));
  eq('… then the words of both', el.value, 'Starší Hana je archivářka v Brně. ni');
  // The focus lent to another window (the command palette): the caret keeps its place.
  el.setSelectionRange(7, 11);
  const { captureFocus, releaseFocus } = await import('../src/focusreturn');
  captureFocus();
  el.blur();
  x.a((e) => (e.description = 'O něco starší Hana je archivářka v Brně.'));
  eq('… and with the focus lent away', el.isConnected ? el.value.slice(el.selectionStart, el.selectionEnd) : 'drawn again', 'Hana');
  releaseFocus();
  x.root.remove();
}
{
  // Pictures: the order the collaborator gave them stays when it wasn't changed here; else the user's.
  const add = async (own: boolean) => {
    const x = await bible();
    x.a((e) => e.images.push(IMG(1), IMG(2)));
    const btns = x.root.querySelectorAll<HTMLButtonElement>(own ? '.bible-thumb-btn.avatar-btn' : '.bible-thumb-btn.del');
    btns[own ? 1 : 2].click();
    x.a((e) => (e.images = own ? [IMG(0), IMG(2), IMG(1)] : [IMG(1), IMG(0), IMG(2), IMG(3)]));
    x.view.save();
    x.root.remove();
    return x.e().images;
  };
  eq('Bible: the collaborator’s avatar stays, or the one chosen here', [await add(false), await add(true)], [[IMG(1), IMG(0), IMG(3)], [IMG(1), IMG(0), IMG(2)]]);
}
{
  // The collaborator's changes one after another while a picture was added here.
  const add = async (start: string[], own: string[], ...theirs: string[][]) => {
    const x = await bible();
    x.a((e) => (e.images = start));
    x.view.refresh();
    (x.view as unknown as { draft: { images: string[] } }).draft.images = own;
    for (const t of theirs) {
      x.a((e) => (e.images = t));
      x.view.refresh();
    }
    x.view.save();
    x.root.remove();
    return x.e().images;
  };
  eq('Bible: pictures – their avatar set by a second change stays; with none before, theirs is first', [await add([IMG(0)], [IMG(0), IMG(9)], [IMG(0), IMG(1)], [IMG(1), IMG(0)]), await add([], [IMG(9)], [IMG(1)])], [[IMG(1), IMG(0), IMG(9)], [IMG(1), IMG(9)]]);
  eq('… the avatar replaced here stays', await add([IMG(0)], [IMG(9)], [IMG(0), IMG(1)]), [IMG(9), IMG(1)]);
}
{
  // Agreed while the caret was in another field, then changed there again.
  const x = await bible();
  x.type('description', 'Hana je archivářka v Praze.');
  x.type('aliases', 'HANKA, HANIČKA, HANČA');
  x.input('name').focus();
  x.a((e) => Object.assign(e, { description: 'Hana je archivářka v Praze.', aliases: ['HANKA', 'HANIČKA', 'HANČA'] }));
  x.a((e) => Object.assign(e, { description: 'Hana je archivářka v Olomouci.', aliases: ['HANKA'] }));
  for (const [f, v] of [['description', 'Hana je archivářka v Olomouci.'], ['aliases', 'HANKA']]) {
    x.input(f).focus();
    x.input(f).dispatchEvent(new Event('focus'));
    eq(`Bible: agreed without the caret, then changed there – ${f} shows it`, x.input(f).value, v);
  }
  x.type('description', 'Hana je archivářka v Olomouci. Má psa.');
  x.view.save();
  eq('… written on: no conflict', [x.e().description, x.e().aliases, open(x.t.b)], ['Hana je archivářka v Olomouci. Má psa.', ['HANKA'], []]);
  x.root.remove();
}
{
  // A citation in the description is one whole for the merge.
  const { savedOver } = await import('../src/formsave');
  const { mergeTyped } = await import('../src/local/mergetext');
  const [b, m, o] = ['Hana [[@r1|s. 12 a]] zde.', 'Hana [[@r1|s. 13 a]] zde.', 'Hana [[@r1|s. 12 b]] zde.'];
  eq('texts with citations merge as in the shared document', [savedOver(b, m, o, 'marks').value, savedOver(b, m, o, 'marks').other], [mergeTyped(b, m, o, true).text, mergeTyped(b, m, o, true).other]);
}

{
  // Saved at once: written in there now, as a field saved while typing (#695) – so a clash found later is said too.
  const x = await bible();
  const told: unknown[] = [];
  onWrote((place, value, was) => told.push([place.field, value, was]));
  x.type('name', 'HANA NOVÁ');
  x.type('dayRate', '1 500');
  x.type('description', 'Hana je z Brna.');
  eq('Bible: nothing is saved while written', told, []);
  x.view.save();
  eq('… saved: each place with what it had', told, [['name', 'HANA NOVÁ', 'HANA'], ['description', 'Hana je z Brna.', 'Hana je archivářka v Brně.'], ['dayRate', '1500', '1000']]);
  onWrote(() => {});
  x.root.remove();
}
// ---- „Titulní strana a dokument“
const title = () => {
  const t = pair((p) => Object.assign(p.meta, { title: 'Film', author: 'Jana', contact: 'Praha\n123 456', intro: 'Motto dne\n===\nPostavy', hdrL: 'Verze 1', lang: 'cs' }));
  const dlg = document.body.appendChild(document.createElement('dialog'));
  const steps: MetaStep[] = [];
  let ask: (() => Promise<boolean>) | null = null;
  const now = (s: MetaStep) => applyMetaStep(t.b, s, 'redo') === 'applied' && !!steps.push(s);
  const view = new TitlePageView(dlg, {
    project: () => t.b,
    locked: () => null,
    save: (next, size, lang) => {
      const s = metaStep(t.b, next, size);
      const lng = <T>(ok: T) => (ok === true && Object.assign(t.b.meta, { lang }), ok);
      if (!s) return lng(true);
      return ask ? ask().then((ok) => ok && (now(s) || ('changed' as const))).then(lng) : lng(now(s));
    },
    pages: () => ({ pageCount: 1 }),
  });
  view.open();
  const f = (n: string) => dlg.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${n}"]`)!;
  const type = (n: string, v: string) => {
    f(n).value = v;
    f(n).dispatchEvent(new Event('input', { bubbles: true }));
  };
  const save = () => {
    const e = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'submitter', { value: dlg.querySelector('button[value="save"]') });
    dlg.querySelector('form')!.dispatchEvent(e);
  };
  return { t, dlg, view, type, f, save, steps, meta: () => t.b.meta as unknown as Record<string, string>, asked: (q: typeof ask) => (ask = q) };
};
{
  const x = title();
  x.type('contact', 'Praha\n123 456\njana@film');
  const intro = [...x.dlg.querySelectorAll<HTMLTextAreaElement>('.tpv-intro-page textarea')];
  intro[1].value = 'Postavy a obsazení';
  intro[1].dispatchEvent(new Event('input', { bubbles: true }));
  x.type('hdrL', 'Verze moje');
  x.type('author', 'Jana Nová');
  x.t.edit((p) => Object.assign(p.meta, { title: 'Nový film', author: 'Petr Starý', contact: 'Agentura Praha\n123 456', intro: 'Dlouhé Motto dne\n===\nPostavy', hdrL: 'Verze 2' }));
  const told: string[] = [];
  onWrote((place) => told.push(place.field));
  x.save();
  const m = x.meta();
  onWrote(() => {});
  eq('title page: each place saved is one written in now', told.sort(), ['author', 'contact', 'hdrL', 'intro']);
  eq('title page: the texts of both', [m.contact, m.intro], ['Agentura Praha\n123 456\njana@film', 'Dlouhé Motto dne\n===\nPostavy a obsazení']);
  eq('… short values: the last save; an untouched field theirs; the dialog closed', [m.author, m.hdrL, m.title, x.dlg.open], ['Jana Nová', 'Verze moje', 'Nový film', false]);
  eq('… theirs among the conflicts, each once', open(x.t.b).sort(), [['author', 'Jana Nová', 'Petr Starý'], ['hdrL', 'Verze moje', 'Verze 2']]);
  eq('… the other device has the same', [x.t.back().meta.contact, open(x.t.a).length], ['Agentura Praha\n123 456\njana@film', 2]);
  eq('… one step of Zpět, back to theirs', [x.steps.length, applyMetaStep(x.t.b, x.steps[0], 'undo'), x.meta().contact, x.meta().author, x.meta().title], [1, 'applied', 'Agentura Praha\n123 456', 'Petr Starý', 'Nový film']);
}
{
  const x = title();
  const intro = x.dlg.querySelector<HTMLTextAreaElement>('.tpv-intro-page textarea')!;
  intro.value = 'Motto noci';
  intro.dispatchEvent(new Event('input', { bubbles: true }));
  x.t.edit((p) => Object.assign(p.meta, { intro: 'Motto týdne\n===\nPostavy' }));
  x.save();
  const found = open(x.t.b);
  eq('title page: the same place of the intro', [x.meta().intro, found.length, found[0][2]!.includes('týdne')], ['Motto noci\n===\nPostavy', 1, true]);
}
{
  // Changed by the collaborator under the question about another paper: put together again, never dropped.
  const x = title();
  let asked = 0;
  x.asked(async () => {
    if (!asked++) x.t.edit((p) => (p.meta.contact = 'Agentura Praha\n123 456'));
    return true;
  });
  x.type('contact', 'Praha\n123 456\njana@film');
  x.save();
  await settle();
  await settle();
  eq('title page: changed under the question – saved with both', [x.meta().contact, x.dlg.open, asked], ['Agentura Praha\n123 456\njana@film', false, 2]);
}
{
  // The project closed with the dialog open: saved with both; nothing written = nothing saved.
  const x = title();
  x.type('contact', 'Praha\n123 456\njana@film');
  x.type('author', 'Jana Nová');
  x.t.edit((p) => Object.assign(p.meta, { contact: 'Agentura Praha\n123 456', author: 'Petr Starý' }));
  x.view.finish();
  eq('title page: the project closed', [x.meta().contact, x.meta().author, open(x.t.b), x.dlg.open], ['Agentura Praha\n123 456\njana@film', 'Jana Nová', [['author', 'Jana Nová', 'Petr Starý']], false]);
  x.view.finish();
  const y = title();
  y.view.finish();
  eq('… what is not saved is known', [y.view.isDirty(), (y.type('author', 'X'), y.view.isDirty())], [false, true]);
  eq('… nothing written: no step', [x.steps.length, y.steps.length], [1, 0]);
}
{
  // main.ts (not loadable here): what the host does around it.
  const src = (await import('node:fs')).readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const has = (s: string) => src.includes(s);
  eq('main.ts: the dialog is saved when the project closes, without a question; the language only when chosen', [/function finishEditing\(\) \{[^}]*titleView\.finish\(\);[^}]*d\.close\(\)/.test(src), has("if (closing) return titleStep(next, state.project.pageSize);"), has('ok === true && chosen && setProjectLang(lang)'), has("titleStepNow(s) || 'changed'")], [true, true, true, true]);
  eq('main.ts: … and when the window closes', [/footnotes\.close\(true\);\n\s*titleView\.finish\(\);\n\s*if \(state\.localEdit\) refresh\(\);\n\s*cloud\.sendNow\(\);[^\n]*\n\s*\},\n\s*save: async \(\) => !store\.pending \|\| \(await store\.saveCurrent\(\)\) \|\| store\.goneUnchanged,/.test(src), has('|| titleView.isDirty() ||')], [true, true]);
  eq('main.ts: another version of a footnote goes into the script', [has("const marksToo = JSON.stringify(p.textMarks ?? []) !== JSON.stringify(before.textMarks ?? []);"), has('const marksDiffer = marksToo ||'), has('side || marksToo ? (p.textMarks ?? []) : undefined')], [true, true, true]);
}
{
  // Stored otherwise than the fields show it (an older file): no collaborator's change.
  const x = title();
  x.view.finish();
  Object.assign(x.t.b.meta, { author: 'Ja\u200bna', contact: 'Praha\r\n123 456', title: 'Film' });
  x.view.open();
  x.type('author', 'Petr');
  x.type('contact', 'Praha\n123 456\njana@film');
  x.save();
  eq('title page: a text stored otherwise is no conflict', [x.meta().author, x.meta().contact, open(x.t.b)], ['Petr', 'Praha\n123 456\njana@film', []]);
  x.view.open();
  x.type('contact', 'Praha\n123 456\npetr@film');
  x.t.b.meta.contact = 'Brno\r\n123 456\r\njana@film';
  x.save();
  eq('title page: the ends of the lines are no change', [x.meta().contact, open(x.t.b)], ['Brno\n123 456\npetr@film', []]);
}

// ---- the other forms of the kind
{
  // A citation of the script edited in its dialog.
  const { CiteMarks } = await import('../src/citeview');
  const { addCite, addRef, updateCite } = await import('../src/research');
  const p = newProject([{ id: 'a1', type: 'action', text: 'Jana pije kávu.' }]);
  sink(() => p);
  const [r1, r2, r3] = ['Kniha', 'Film', 'Článek'].map((t) => addRef(p, { title: t }).id);
  const c = addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Jana' }, r1, '12')!;
  const marks = new CiteMarks({ editor: { restoreCaret: () => {}, getBlocks: () => p.blocks }, paperWrap: document.createElement('div'), project: () => p, readOnly: () => false, step: (f: (q: Project) => boolean) => f(p), say: () => {}, openRef: () => {}, openResearch: () => {} } as never);
  (marks as unknown as { openDialog(c: unknown): void }).openDialog(p.research!.cites.find((x) => x.id === c.id));
  const d = document.querySelector<HTMLDialogElement>('dialog.cite-dialog')!;
  const inputs = d.querySelectorAll<HTMLInputElement>('input');
  inputs[1].value = '34';
  d.querySelector('select')!.value = r2;
  updateCite(p, c.id, { ref: r3, locator: '56' });
  const e = new Event('submit', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'submitter', { value: d.querySelector('button[value="ok"]') });
  d.querySelector('form')!.dispatchEvent(e);
  d.close();
  await settle();
  const now = p.research!.cites.find((x) => x.id === c.id)!;
  eq('a citation: the last save, theirs among the conflicts', [now.ref, now.locator, open(p).sort()], [r2, '34', [['locator', '34', '56'], ['ref', r2, r3]]]);
  const again = async (own: { ref?: string; locator?: string }, theirs: { ref?: string; locator?: string }) => {
    updateCite(p, c.id, { ref: r1, locator: '12' });
    p.mergeConflicts = [];
    (marks as unknown as { openDialog(c: unknown): void }).openDialog(p.research!.cites.find((x) => x.id === c.id));
    const d2 = document.querySelector<HTMLDialogElement>('dialog.cite-dialog')!;
    if (own.locator !== undefined) d2.querySelectorAll<HTMLInputElement>('input')[1].value = own.locator;
    if (own.ref) d2.querySelector('select')!.value = own.ref;
    updateCite(p, c.id, theirs);
    const e2 = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(e2, 'submitter', { value: d2.querySelector('button[value="ok"]') });
    d2.querySelector('form')!.dispatchEvent(e2);
    d2.close();
    await settle();
    const n = p.research!.cites.find((x) => x.id === c.id)!;
    return [n.ref, n.locator ?? null, open(p)];
  };
  eq('… a page removed there: its place is known', await again({ locator: '34' }, { locator: '' }), [r1, '34', [['locator', '34', '']]]);
  resolveConflict(p, rec(p, 'locator').id, 'other');
  eq('… used: no place at all', 'locator' in p.research!.cites.find((x) => x.id === c.id)!, false);
  eq('… a page cleared over theirs', [await again({ locator: '' }, { locator: '56' }), resolveConflict(p, rec(p, 'locator').id, 'other').ok, p.research!.cites.find((x) => x.id === c.id)!.locator], [[r1, null, [['locator', '', '56']]], true, '56']);
  eq('… recorded as it is stored', await again({ locator: 's.  34' }, { locator: '56' }), [r1, 's. 34', [['locator', 's. 34', '56']]]);
  eq('… the source and the page are two fields', await again({ ref: r2 }, { locator: '56' }), [r2, '56', []]);
  await again({ ref: r2 }, { ref: r3 });
  p.research!.refs = p.research!.refs.filter((r) => r.id !== r3);
  eq('… their source deleted since: not used', resolveConflict(p, rec(p, 'ref').id, 'other').ok, false);
  p.research!.refs.push({ ...p.research!.refs[0], id: r3 });
  eq('… nothing changed here: theirs', await again({}, { ref: r3, locator: '7' }), [r3, '7', []]);
}
{
  // The page target.
  const { PageTargetView, TARGET_CHANGED } = await import('../src/pagetargetview');
  const { applyLayoutStep, targetStep } = await import('../src/pagelayout');
  const p = newProject([{ id: 'a1', type: 'action', text: 'x' }]);
  sink(() => p);
  const heard: string[] = [];
  let asked: (() => void) | null = null;
  const step = (s: Parameters<typeof applyLayoutStep>[1]) => applyLayoutStep(p, s, 'redo') === 'applied';
  const view = new PageTargetView({ project: () => p, pages: () => 1, locked: () => null, step: (s) => (asked ? Promise.resolve(asked()).then(() => step(s)) : step(s)), say: (m) => heard.push(m), openSettings: () => {}, flush: () => {}, undo: () => {}, redo: () => {} });
  const set = (n: number) => {
    applyLayoutStep(p, targetStep(p, n)!, 'redo');
    view.refresh();
  };
  set(90);
  view.open();
  const input = view.dlg.querySelector<HTMLInputElement>('input[name="target"]')!;
  const ok = () => view.dlg.querySelector<HTMLButtonElement>('[data-act="set"]')!.click();
  set(95);
  eq('the target: not typed in, the field follows', input.value, '95');
  ok();
  eq('… confirmed as it is: theirs stays', [p.pageLayout?.target, open(p)], [95, []]);
  input.value = '100';
  set(110);
  ok();
  ok();
  eq('… typed over theirs: mine, theirs among the conflicts once', [p.pageLayout?.target, open(p)], [100, [['target', '100', '110']]]);
  resolveConflict(p, rec(p, 'target').id, 'other');
  eq('… used: a number', p.pageLayout?.target, 110);
  view.refresh();
  input.focus();
  input.value = '120';
  set(130);
  input.value = '110';
  ok();
  eq('… written back to what was there: theirs stays', [p.pageLayout?.target, input.value, open(p)], [130, '130', []]);
  input.value = '';
  set(140);
  ok();
  const gone = rec(p, 'target');
  eq('… cleared over theirs: the place is there', [p.pageLayout, gone.other, viewConflict(p, gone).canUseOther, resolveConflict(p, gone.id, 'other').ok, p.pageLayout?.target], [undefined, '140', true, true, 140]);
  view.refresh();
  input.focus();
  input.value = '150';
  applyLayoutStep(p, targetStep(p, null)!, 'redo');
  view.refresh();
  ok();
  resolveConflict(p, rec(p, 'target').id, 'other');
  eq('… and the other way: none again', p.pageLayout, undefined);
  view.refresh();
  p.mergeConflicts = [];
  input.focus();
  input.value = '100';
  ok();
  eq('… own target alone is no conflict', [p.pageLayout, open(p)].map((x) => (Array.isArray(x) ? x : x?.target)), [100, []]);
  applyLayoutStep(p, targetStep(p, null)!, 'redo');
  view.refresh();
  asked = () => set(160);
  input.value = '155';
  ok();
  await settle();
  eq('… changed under the question about locked pages: said', [p.pageLayout?.target, input.value, heard], [160, '160', [TARGET_CHANGED]]);
  view.dlg.close();
}
{
  // The text of a heading rule: no place in the list (D-147) – said.
  const { ScriptColorsView } = await import('../src/scriptcolorsview');
  const { applyColorStep } = await import('../src/scriptcolors');
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p.scriptColors = { rules: [{ id: 'r1', field: 'time', text: 'NOC', color: '#3355aa' }], chars: {} };
  sink(() => p);
  const view: InstanceType<typeof ScriptColorsView> = new ScriptColorsView({ project: () => p, blocks: () => p.blocks, locked: () => null, step: (s: never) => applyColorStep(p, s, 'redo') === 'applied', restep: () => {}, forget: () => {}, undo: () => {}, redo: () => {} } as never);
  view.openRules();
  const input = () => document.querySelector<HTMLInputElement>('#dlg-hrules input[data-text]')!;
  const remote = (text: string, color = '#3355aa') => {
    p.scriptColors = { ...p.scriptColors!, rules: [{ ...p.scriptColors!.rules[0], text, color }] };
    view.refresh();
  };
  input().focus();
  input().value = 'VEČER';
  remote('RÁNO');
  remote('SVÍTÁNÍ');
  remote('SVÍTÁNÍ', '#aa3355');
  said.length = 0;
  input().dispatchEvent(new Event('change', { bubbles: true }));
  eq('a heading rule: mine saved, theirs said once', [p.scriptColors!.rules[0].text, said], ['VEČER', ['SVÍTÁNÍ']]);
  input().value = 'NOC';
  input().dispatchEvent(new Event('change', { bubbles: true }));
  eq('… nothing said without their change', said.length, 1);
  input().focus();
  input().value = 'DEN';
  remote('ÚSVIT');
  input().value = 'NOC';
  input().dispatchEvent(new Event('change', { bubbles: true }));
  eq('… written back to what was there: theirs stays', [p.scriptColors!.rules[0].text, input().value, said.length], ['ÚSVIT', 'ÚSVIT', 1]);
  document.querySelector<HTMLDialogElement>('#dlg-hrules')!.close();
}
{
  // A strip's own length.
  const { Stripboard } = await import('../src/stripboard');
  let p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p.schedule.days.push({ id: 'd1', date: '2027-01-01', title: '', callTime: '', notes: '', items: [{ id: 'i1', sceneId: 's1', pageCountEighths: 2 }] } as never);
  sink(() => p);
  const root = document.body.appendChild(document.createElement('div'));
  const v = new Stripboard(root, { project: () => p, scenes: () => getScenes(p.blocks), change: () => {}, openScene: () => {}, readOnly: () => false, exportPdf: () => {}, say: () => {} });
  v.setVisible(true);
  await settle();
  const item = () => p.schedule.days[0].items[0];
  (v as unknown as { editPages(c: HTMLElement, i: unknown, f: unknown): void }).editPages(root.querySelector<HTMLElement>('.strip')!.appendChild(document.createElement('span')), item(), { eighths: 1 });
  const input = root.querySelector<HTMLInputElement>('.strip-pages-input')!;
  input.value = '5/8';
  p = clone(p);
  item().pageCountEighths = 3;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
  eq('a strip: mine, theirs among the conflicts in words', [item().pageCountEighths, open(p), shownVersion(p, rec(p, 'pageCountEighths'), '3'), shownVersion(p, rec(p, 'pageCountEighths'), '')], [5, [['pageCountEighths', '5', '3']], '3/8', 'podle scénáře']);
  // Emptied (by the script) over theirs; the very same length as theirs: nothing to tell.
  for (const [mine, other, now] of [['', 4, undefined], ['6/8', 6, 6]] as const) {
    p.mergeConflicts = [];
    v.refresh();
    (v as unknown as { editPages(c: HTMLElement, i: unknown, f: unknown): void }).editPages(root.querySelector<HTMLElement>('.strip')!.appendChild(document.createElement('span')), item(), { eighths: 1 });
    const field = root.querySelector<HTMLInputElement>('.strip-pages-input')!;
    field.value = mine;
    item().pageCountEighths = other;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    eq(`… „${mine}“ over ${other}`, [item().pageCountEighths, open(p)], [now, now === undefined ? [['pageCountEighths', '', '4']] : []]);
  }
  // Changed there before the field was opened: what it shows is known, nothing to tell.
  p.mergeConflicts = [];
  v.refresh();
  const old = { ...item(), pageCountEighths: 1 };
  item().pageCountEighths = 3;
  (v as unknown as { editPages(c: HTMLElement, i: unknown, f: unknown): void }).editPages(root.querySelector<HTMLElement>('.strip')!.appendChild(document.createElement('span')), old, { eighths: 1 });
  const field = root.querySelector<HTMLInputElement>('.strip-pages-input')!;
  field.value = '7/8';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
  eq('… own length alone is no conflict', [item().pageCountEighths, open(p)], [7, []]);
  root.remove();
}
{
  // The day of a task and the colour of a status: the field stays while it is being picked.
  const { WorkView } = await import('../src/workview');
  const { addStatus, addTask, editStatus, editTask, editWork, ensureWork } = await import('../src/work');
  const p = newProject([]);
  sink(() => p);
  const w = ensureWork(p);
  w.tasks = [];
  w.statuses = [];
  addTask(w, { text: 'U1', by: '' });
  addStatus(w, 'S1', '#112233');
  const [t, s] = [w.tasks[0].id, w.statuses[0].id];
  const v: InstanceType<typeof WorkView> = new WorkView({
    project: () => p,
    ui: { work: () => p.work!, me: () => null, people: () => [], askName: async () => null, setMyName: () => {}, addSuggested: () => false, manageStatuses: () => {} },
    locked: () => null,
    edit: (f: (w: never) => unknown) => editWork(p, f as never) && (v.refresh(), true),
    undo: () => {},
    redo: () => {},
    say: () => {},
    refName: () => '',
    openRef: () => {},
    scenes: () => [],
    cards: () => [],
  } as never);
  const field = (key: string) => v.dlg.querySelector<HTMLInputElement>(`[data-key="${key}"]`)!;
  const over = (key: string, mine: string, theirs: (() => void) | null) => {
    p.mergeConflicts = [];
    const el = field(key);
    el.focus();
    el.value = mine;
    theirs?.();
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return open(p);
  };
  v.open('tasks');
  eq('a task’s day: own alone is no conflict', [over(`due-${t}`, '2027-01-01', null), p.work!.tasks[0].due], [[], '2027-01-01']);
  eq('… over theirs', [over(`due-${t}`, '2027-01-05', () => editWork(p, (x) => editTask(x, t, { due: '2027-02-02' }))), p.work!.tasks[0].due], [[['due', '2027-01-05', '2027-02-02']], '2027-01-05']);
  {
    const el = field(`due-${t}`);
    el.focus();
    el.value = '2027-01-06';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    eq('… typed on: one record with the day that stays, theirs can be used', [open(p), viewConflict(p, rec(p, 'due')).canUseOther], [[['due', '2027-01-06', '2027-02-02']], true]);
    // Digit by digit through the collaborator's day (2. on the way to 21., #695).
    for (const day of ['2027-02-02', '2027-02-21']) {
      el.value = day;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    eq('… through theirs to another one: still one record', [open(p), viewConflict(p, rec(p, 'due')).canUseOther], [[['due', '2027-02-21', '2027-02-02']], true]);
    el.value = '2027-02-02';
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur'));
    eq('… theirs after all: nothing to choose from', [open(p), p.work!.tasks[0].due], [[], '2027-02-02']);
    // Chromium sends `blur` to a focused field taken out of the page (happy-dom doesn't): the day is still being typed.
    const body = field(`due-${t}`).closest('.wk-panel')!.parentElement!;
    const replace = body.replaceChildren.bind(body);
    body.replaceChildren = (...n: (Node | string)[]) => {
      (document.activeElement as HTMLElement | null)?.dispatchEvent(new Event('blur'));
      replace(...n);
    };
    const digit = (day: string) => {
      const f = field(`due-${t}`);
      f.focus();
      f.value = day;
      f.dispatchEvent(new Event('change', { bubbles: true }));
    };
    p.mergeConflicts = [];
    over(`due-${t}`, '2027-05-01', () => editWork(p, (x) => editTask(x, t, { due: '2027-05-02' })));
    for (const day of ['2027-05-02', '2027-05-21']) digit(day);
    eq('… each digit draws the dialog again: one record with the day that stays', open(p), [['due', '2027-05-21', '2027-05-02']]);
    body.replaceChildren = replace;
  }
  eq('… cleared over theirs, used', [over(`due-${t}`, '', () => editWork(p, (x) => editTask(x, t, { due: '2027-03-03' }))), resolveConflict(p, rec(p, 'due').id, 'other').ok, p.work!.tasks[0].due], [[['due', '', '2027-03-03']], true, '2027-03-03']);
  v.refresh();
  eq('… over a cleared one, used: none', [over(`due-${t}`, '2027-04-04', () => editWork(p, (x) => editTask(x, t, { due: '' }))), resolveConflict(p, rec(p, 'due').id, 'other').ok, 'due' in p.work!.tasks[0]], [[['due', '2027-04-04', '']], true, false]);
  v.open('statuses');
  eq('a status’s colour over theirs', [over(`color-${s}`, '#445566', () => editWork(p, (x) => editStatus(x, s, { color: '#778899' }))), p.work!.statuses[0].color], [[['color', '#445566', '#778899']], '#445566']);
  v.dlg.close();
}
{
  // The colours of the revisions, picked while a collaborator set another one: no place in the list, so said.
  const { RevisionsView } = await import('../src/revisionsview');
  const { nextRevision, paletteOf, setPalette, makeColor } = await import('../src/revpalette');
  const p = newProject([]);
  sink(() => p);
  p.revisions.list.push({ ...nextRevision(p.revisions), id: 'r1', name: 'První' } as never);
  p.revisions.current = 'r1';
  const v: InstanceType<typeof RevisionsView> = new RevisionsView({
    project: () => p,
    revisions: { currentRevision: () => p.revisions.list[0] } as never,
    step: (f) => (f(), true),
    readOnly: () => false,
    lockPages: () => {},
    unlockPages: async () => {},
    markKeys: '',
    changed: () => v.refresh(),
  });
  v.open();
  const dlg = [...document.querySelectorAll<HTMLDialogElement>('dialog.rev-dialog')].pop()!;
  const pick = (key: string, mine: string, theirs?: () => void) => {
    said.length = 0;
    const el = dlg.querySelector<HTMLInputElement>(`[data-key="${key}"]`)!;
    el.focus();
    el.value = mine;
    theirs?.();
    v.refresh();
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return [...said];
  };
  const paper = () => p.revisions.list[0].color?.paper;
  eq('a revision’s colour: own alone says nothing', [pick('rc-r1', '#112233'), paper()], [[], '#112233']);
  eq('… over theirs: said', [pick('rc-r1', '#445566', () => (p.revisions.list[0].color = makeColor('Jiná', '#778899') as never)), paper()], [['#778899'], '#445566']);
  eq('a colour of the order: own alone says nothing', [pick('pc1', '#112233'), paletteOf(p.revisions)[1].paper], [[], '#112233']);
  eq('… over theirs: said', [pick('pc1', '#445566', () => setPalette(p.revisions, paletteOf(p.revisions).map((x, i) => (i === 1 ? makeColor(x.name, '#778899') : x)))), paletteOf(p.revisions)[1].paper], [['#778899'], '#445566']);
  dlg.close();
}
{
  // The bubble of a footnote, saved when it closes.
  const { ScriptEditor } = await import('../src/editor');
  const { FootnoteBubble, FOOTNOTE_CHANGED, FOOTNOTE_DELETE_CHANGED } = await import('../src/footnoteview');
  const p = newProject([{ id: 'a1', type: 'action', text: 'Petr sedí.' }]);
  sink(() => p);
  const root = document.body.appendChild(document.createElement('div'));
  root.className = 'script';
  const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
  p.textMarks = [{ b: 'a1', s: 3, e: 4, k: 'footnote', note: { id: 'n1', text: 'Petr je soused.' } }] as never;
  ed.load(p.blocks);
  await settle();
  const notes: string[] = [];
  const bubble = new FootnoteBubble({ editor: ed, readOnly: () => false, notify: (m) => notes.push(m), showScript: () => {} });
  // The mark made in the editor itself.
  const at = document.createRange();
  const text = root.querySelector('[data-id="a1"]')!;
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  at.setStart(walker.nextNode()!, 4);
  at.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(at);
  document.dispatchEvent(new Event('selectionchange'));
  bubble.insert();
  const input = bubble.el.querySelector<HTMLTextAreaElement>('textarea')!;
  input.value = 'Petr je soused.';
  bubble.close(true);
  const mark = () => ed.footnoteAt(root.querySelector('.fm-fn'))!;
  const { id } = mark();
  const edit = (mine: string, theirs: string) => {
    bubble.open(id, mark().text, false);
    ed.setFootnote(id, theirs);
    input.value = mine;
    said.length = 0;
    const seen: unknown[] = [];
    onClash({ value: () => undefined, keep: (c) => seen.push([c.place?.col, c.kept, c.other]) });
    bubble.close(true);
    return seen;
  };
  const told: unknown[] = [];
  onWrote((place, value, was) => told.push([place.col, value, was]));
  eq('a footnote: the words of both', [edit('Petr je soused Jany.', 'Starý Petr je soused.'), mark().text], [[], 'Starý Petr je soused Jany.']);
  eq('… written in now', told, [['footnote', 'Starý Petr je soused Jany.', 'Starý Petr je soused.']]);
  onWrote(() => {});
  eq('… the same place: mine, theirs among the conflicts', [edit('Starý Petr je bratr Jany.', 'Starý Petr je strýc Jany.'), mark().text], [[['footnote', 'Starý Petr je bratr Jany.', 'Starý Petr je strýc Jany.']], 'Starý Petr je bratr Jany.']);
  eq('… emptied here, changed there: it stays and it is said', [edit('', 'Petr.'), mark().text, notes], [[], 'Petr.', [FOOTNOTE_CHANGED]]);
  const { FOOTNOTE_MAX } = await import('../src/textmarks');
  const long = 'a'.repeat(FOOTNOTE_MAX - 10);
  eq('… both together too long: mine, theirs whole among the conflicts', [edit(`Petr. ${long}`, 'Starý a velmi vážený Petr.'), mark().text === `Petr. ${long}`], [[['footnote', `Petr. ${long}`, 'Starý a velmi vážený Petr.']], true]);
  // „Použít druhou“ of its record, as main.ts puts it into the script.
  const q = { ...p, blocks: ed.getBlocks(), textMarks: JSON.parse(JSON.stringify(ed.getTextMarks())), mergeConflicts: [] } as Project;
  keepOverwritten(q, { col: 'footnote', item: id, field: 'text' }, mark().text, 'Petr je soused.');
  eq('… theirs used', [resolveConflict(q, rec(q, 'text').id, 'other').ok, (ed.replaceBlocks(q.blocks, undefined, true, undefined, q.textMarks), mark().text)], [true, 'Petr je soused.']);
  // Deleted here, changed there: their text first, the second click deletes.
  notes.length = 0;
  const del = [...bubble.el.querySelectorAll('button')].find((b) => b.textContent === 'Smazat poznámku')!;
  bubble.open(id, mark().text, false);
  ed.setFootnote(id, 'Petr je kolega.');
  del.click();
  eq('… deleted here, changed there: shown first', [mark()?.text, input.value, bubble.isOpen, notes], ['Petr je kolega.', 'Petr je kolega.', true, [FOOTNOTE_DELETE_CHANGED]]);
  del.click();
  eq('… then deleted', [root.querySelector('.fm-fn'), bubble.isOpen], [null, false]);
}
onClash(null);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
