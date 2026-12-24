// Two windows of one device with the same LOCAL file of the owner's own shared project (#581, D-070, D-074):
// both edit, both are live. Each window = its editor content, its merge base of the file (store.ts writeLocal)
// and its replica of the shared document (session.ts); the file and the updates travel separately.
import './offline-setup';
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { merge3, sameShared } from '../src/local/merge';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

interface Win {
  eng: SyncEngine;
  p: Project;
  base: string;
}
function setup() {
  const start = normalizeProject(newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí.'), B('a2', 'action', 'Prší.')]));
  const seed = new SyncEngine();
  seed.seed(start);
  const state = Y.encodeStateAsUpdate(seed.doc);
  const file = { text: JSON.stringify(start) };
  const win = (): Win => {
    const eng = new SyncEngine();
    Y.applyUpdate(eng.doc, state, REMOTE_ORIGIN);
    return { eng, p: eng.read(clone(start)), base: file.text };
  };
  const push = (w: Win) => {
    w.eng.pushBlocks(w.p.blocks);
    w.eng.pushData(w.p);
  };
  /** Typing in a window (localEdit). */
  const edit = (w: Win, id: string, text: string) => {
    w.p.blocks.find((b) => b.id === id)!.text = text;
    push(w);
  };
  /** store.ts writeLocal: another window wrote the file since -> merged, shown (and so sent), then written. */
  const save = (w: Win) => {
    if (file.text !== w.base) {
      const disk = normalizeProject(JSON.parse(file.text));
      if (!sameShared(disk, w.p)) {
        w.p = merge3(normalizeProject(JSON.parse(w.base)), w.p, disk, {}).project;
        push(w);
      }
    }
    file.text = JSON.stringify(w.p);
    w.base = file.text;
  };
  /** What `from` has reaches `to` (controller.ts remote(): own changes first, then read and shown). */
  const deliver = (from: Win, to: Win) => {
    Y.applyUpdate(to.eng.doc, Y.encodeStateAsUpdate(from.eng.doc, Y.encodeStateVector(to.eng.doc)), REMOTE_ORIGIN);
    push(to);
    to.p = to.eng.read(to.p);
  };
  const settle = (...ws: Win[]) => {
    for (let i = 0; i < 3; i++) for (const a of ws) for (const b of ws) if (a !== b) deliver(a, b);
  };
  const text = (w: Win) => w.p.blocks.map((b) => b.text).join('|');
  const conflicts = (w: Win) => (w.p.mergeConflicts ?? []).length;
  return { win, edit, save, deliver, settle, text, conflicts, push };
}

{
  const t = setup();
  const [a, b] = [t.win(), t.win()];
  t.edit(a, 'a1', 'Petr sedí. ALFA');
  t.deliver(a, b);
  t.save(a);
  t.edit(b, 'a2', 'Prší. BETA');
  t.save(b);
  t.settle(a, b);
  t.save(a);
  eq('W1 the update comes before the file: both texts once, no conflict', [t.text(a), t.text(b), t.conflicts(a)], ['INT. KAVÁRNA - DEN|Petr sedí. ALFA|Prší. BETA', 'INT. KAVÁRNA - DEN|Petr sedí. ALFA|Prší. BETA', 0]);
}
{
  const t = setup();
  const [a, b] = [t.win(), t.win()];
  t.edit(a, 'a1', 'Petr sedí. ALFA');
  t.save(a);
  t.edit(b, 'a2', 'Prší. BETA');
  t.save(b);
  t.settle(a, b);
  eq('W2 the file comes before the update (offline, slow line): both texts once', [t.text(a), t.text(b), t.conflicts(a)], ['INT. KAVÁRNA - DEN|Petr sedí. ALFA|Prší. BETA', 'INT. KAVÁRNA - DEN|Petr sedí. ALFA|Prší. BETA', 0]);
}
{
  const t = setup();
  const [a, b] = [t.win(), t.win()];
  a.p.blocks.push(B('n1', 'action', 'Nový odstavec.'));
  t.push(a);
  t.save(a);
  t.edit(b, 'a2', 'Prší. BETA');
  t.save(b);
  t.settle(a, b);
  eq('W3 a new paragraph, the file before the update: once', [t.text(a), t.text(b)], ['INT. KAVÁRNA - DEN|Petr sedí.|Prší. BETA|Nový odstavec.', 'INT. KAVÁRNA - DEN|Petr sedí.|Prší. BETA|Nový odstavec.']);
}
{
  const t = setup();
  const [a, b] = [t.win(), t.win()];
  t.edit(a, 'a1', 'Petr sedí. ALFA');
  t.save(a);
  t.edit(a, 'a1', 'Petr sedí. ALFA a dál');
  t.deliver(a, b);
  t.save(b);
  t.settle(a, b);
  eq('W4 the file is behind the live copy: the newer text once, no conflict', [t.text(a), t.text(b), t.conflicts(b)], ['INT. KAVÁRNA - DEN|Petr sedí. ALFA a dál|Prší.', 'INT. KAVÁRNA - DEN|Petr sedí. ALFA a dál|Prší.', 0]);
}
{
  const t = setup();
  const [a, b, c] = [t.win(), t.win(), t.win()];
  t.edit(a, 'a1', 'Petr sedí. ALFA');
  t.save(a);
  t.settle(a, b, c);
  t.edit(c, 'a1', 'Petr sedí.');
  t.deliver(c, b);
  t.save(b);
  t.settle(a, b, c);
  eq("W5 a colleague's deletion the file doesn't have yet stays deleted", [t.text(a), t.text(b), t.text(c)], Array(3).fill('INT. KAVÁRNA - DEN|Petr sedí.|Prší.'));
}
console.log(fails ? `\n${fails} FAILED` : '\nALL OK');
process.exit(fails ? 1 : 0);
