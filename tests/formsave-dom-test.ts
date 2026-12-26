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
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { applySharedConflicts, keepOverwritten, placeValue, resolveConflict, viewConflict } = await import('../src/conflicts');
const { shownVersion } = await import('../src/conflictwords');
const { onClash } = await import('../src/livefield');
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
  eq(`Bible: the same place (${inField ? 'the caret in it' : 'the entry drawn again'}) – mine in the text, theirs among the conflicts`, [x.e().description.trim(), open(x.t.b).length > 0 && open(x.t.b).every((c) => c[2]!.includes('Olomouci'))], ['Hana je archivářka v Praze.', true]);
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
    revName: () => '',
    pages: () => 1,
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
  x.save();
  const m = x.meta();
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
  const lang = x.dlg.querySelector<HTMLSelectElement>('select[name="lang"]')!;
  const [mine, theirs] = [...lang.options].map((o) => o.value).filter((v) => v !== 'cs');
  lang.value = mine;
  x.t.edit((p) => Object.assign(p.meta, { intro: 'Motto týdne\n===\nPostavy', lang: theirs }));
  x.save();
  const found = open(x.t.b);
  eq('title page: the same place of the intro, the language', [x.meta().intro, x.meta().lang, found.length, found.some((c) => c[0] === 'intro' && c[2]!.includes('týdne')), found.some((c) => c[0] === 'lang' && c[2] === theirs)], ['Motto noci\n===\nPostavy', mine, 2, true, true]);
  const c = rec(x.t.b, 'lang');
  eq('… the language by its name', shownVersion(x.t.b, c, theirs) !== theirs, true);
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
}
{
  // The page target.
  const { PageTargetView } = await import('../src/pagetargetview');
  const { applyLayoutStep, targetStep } = await import('../src/pagelayout');
  const p = newProject([{ id: 'a1', type: 'action', text: 'x' }]);
  sink(() => p);
  const view = new PageTargetView({ project: () => p, pages: () => 1, locked: () => null, step: (s) => applyLayoutStep(p, s, 'redo') === 'applied', say: () => {}, openSettings: () => {}, flush: () => {}, undo: () => {}, redo: () => {} });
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
  view.dlg.close();
}
{
  // The text of a heading rule: no place in the list (D-147) – said.
  const { ScriptColorsView } = await import('../src/scriptcolorsview');
  const { applyColorStep } = await import('../src/scriptcolors');
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p.scriptColors = { rules: [{ id: 'r1', field: 'time', text: 'NOC', color: '#3355aa' }], chars: {} } as never;
  sink(() => p);
  const view: InstanceType<typeof ScriptColorsView> = new ScriptColorsView({ project: () => p, blocks: () => p.blocks, locked: () => null, step: (s: never) => applyColorStep(p, s, 'redo') === 'applied', restep: () => {}, forget: () => {}, undo: () => {}, redo: () => {} } as never);
  view.openRules();
  const input = () => document.querySelector<HTMLInputElement>('#dlg-hrules input[data-text]')!;
  const remote = (text: string) => {
    p.scriptColors = { ...p.scriptColors!, rules: [{ ...p.scriptColors!.rules[0], text }] };
    view.refresh();
  };
  input().focus();
  input().value = 'VEČER';
  remote('RÁNO');
  remote('SVÍTÁNÍ');
  said.length = 0;
  input().dispatchEvent(new Event('change', { bubbles: true }));
  eq('a heading rule: mine saved, theirs said once', [p.scriptColors!.rules[0].text, said], ['VEČER', ['SVÍTÁNÍ']]);
  input().value = 'NOC';
  input().dispatchEvent(new Event('change', { bubbles: true }));
  eq('… nothing said without their change', said.length, 1);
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
  root.remove();
}
{
  // The bubble of a footnote, saved when it closes.
  const { ScriptEditor } = await import('../src/editor');
  const { FootnoteBubble, FOOTNOTE_CHANGED } = await import('../src/footnoteview');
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
  eq('a footnote: the words of both', [edit('Petr je soused Jany.', 'Starý Petr je soused.'), mark().text], [[], 'Starý Petr je soused Jany.']);
  eq('… the same place: mine, theirs among the conflicts', [edit('Starý Petr je bratr Jany.', 'Starý Petr je strýc Jany.'), mark().text], [[['footnote', 'Starý Petr je bratr Jany.', 'Starý Petr je strýc Jany.']], 'Starý Petr je bratr Jany.']);
  eq('… emptied here, changed there: it stays and it is said', [edit('', 'Petr.'), mark().text, notes], [[], 'Petr.', [FOOTNOTE_CHANGED]]);
}
onClash(null);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
