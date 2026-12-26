// A research note open on two devices at once (#679, D-240): a colleague's change of its text comes while the caret
// stands in it and the user has typed – the text of both stays, whatever the order, and nothing is doubled. Two real
// engines (SyncEngine, D-198 / D-199) and the Rešerše workspace of one of them; the other device writes its project.
import { settle } from './dom-setup';
import * as Y from 'yjs';
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { ResearchView } = await import('../src/researchview');
const { editorOf } = await import('../src/noteeditor');
const { applySharedConflicts } = await import('../src/conflicts');
const { addNote, noteById, updateNote } = await import('../src/research');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;
type Editor = import('../src/noteeditor').NoteEditor;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const base = (): Project => newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);

interface Device {
  e: InstanceType<typeof SyncEngine>;
  p: Project;
  /** The project changed from elsewhere (main.ts applyRemoteProject). */
  shown(): void;
}
/** What the other device sent arrives (controller.ts `remote`): own edits go first, then the shared state is read and shown. */
const deliver = (from: Device, to: Device) => {
  from.e.pushData(from.p);
  Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
  to.e.pushData(to.p);
  const next = to.e.read(to.p);
  to.p.research = next.research;
  applySharedConflicts(to.p, next);
  to.shown();
};
const open = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');

/** A (writes its project) and B (the Rešerše workspace with the note `n1`, `n2` beside it on request). */
const pair = async (ca: number, cb: number, text = 'Zaklad.') => {
  const pa = base();
  addNote(pa, { id: 'n1', title: 'Poznámka', text });
  addNote(pa, { id: 'n2', title: 'Druhá', text: 'Vedle.' });
  const device = (client: number, p: Project): Device => {
    const e = new SyncEngine();
    e.doc.clientID = client;
    watchOverwrites(e, [REMOTE_ORIGIN]);
    return { e, p, shown: () => {} };
  };
  const a = device(ca, pa);
  a.e.seed(pa);
  const b = device(cb, base());
  Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
  b.p = clone(b.e.read(b.p));
  const root = document.body.appendChild(document.createElement('div'));
  const said: string[] = [];
  const view = new ResearchView(root, {
    project: () => b.p,
    scenes: () => getScenes(b.p.blocks),
    change: () => {},
    readOnly: () => false,
    skipped: () => said.push('skipped'),
    say: (t) => said.push(t),
    openScene: () => {},
    openEntity: () => {},
    openCite: () => {},
    shared: () => true,
  });
  b.shown = () => {
    view.history.seal();
    view.refresh();
  };
  view.setVisible(true);
  view.focusNote('n1');
  const ed = (id = 'n1'): Editor => editorOf(root.querySelector(`[data-note="${id}"] [data-field="text"]`))!;
  const enter = async (at = ed().value.length) => {
    ed().el.focus();
    await settle();
    ed().setSelectionRange(at, at);
  };
  await settle();
  return { a, b, view, root, said, ed, enter, textOf: (p: Project, id = 'n1') => noteById(p, id)!.text };
};
const type = (ed: Editor, t: string) => {
  for (const ch of t) ed.el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true }));
};

// ---- the steps of #679, whichever device's version the shared document would keep
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const { a, b, root, ed, enter, textOf } = await pair(ca, cb);
  const name = `clients ${ca}/${cb}`;
  await enter();
  type(ed(), ' B-prvni.');
  deliver(b, a);
  eq(`${name}: A sees what B wrote`, textOf(a.p), 'Zaklad. B-prvni.');
  updateNote(a.p, 'n1', { text: `A-dulezite. ${textOf(a.p)}` });
  deliver(a, b);
  eq(`${name}: B sees A's text in the field it is writing in, the caret with its place`, [ed().value, ed().selectionStart, document.activeElement === ed().el], ['A-dulezite. Zaklad. B-prvni.', 28, true]);
  type(ed(), ' B-druhe.');
  deliver(b, a);
  deliver(a, b);
  const all = 'A-dulezite. Zaklad. B-prvni. B-druhe.';
  eq(`${name}: the text of both on both devices, nothing twice, no conflict`, [textOf(a.p), textOf(b.p), ed().value, open(a.p).length, open(b.p).length], [all, all, all, 0, 0]);
  root.remove();
}

// ---- A's change comes while B is typing: what B typed last is not sent yet
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const { a, b, root, ed, enter, textOf } = await pair(ca, cb);
  await enter();
  type(ed(), ' B-pr');
  updateNote(a.p, 'n1', { text: 'A-dulezite. Zaklad.' });
  deliver(a, b);
  type(ed(), 'vni.');
  deliver(b, a);
  deliver(a, b);
  const all = 'A-dulezite. Zaklad. B-prvni.';
  eq(`clients ${ca}/${cb}: typed in the middle of it – the text of both`, [textOf(a.p), textOf(b.p), ed().value, open(a.p).length], [all, all, all, 0]);
  root.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL OK');
process.exit(fails ? 1 : 0);
