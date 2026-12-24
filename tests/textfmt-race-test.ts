// #596 – reproduction: the exact steps of the issue on two copies of a shared project.
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { groupMarks, shift, type Span } from '../src/textmarks';
import { newProject, type Project } from '../src/types';

const p: Project = { ...newProject(), blocks: [{ id: 'a', type: 'action', text: 'vychladla.' }] };
const NET = { net: true };
let fails = 0;
for (const [ca, cb] of [[1, 2], [2, 1]]) for (const before of [true, false]) for (const twoStep of [true, false]) {
  const a = new SyncEngine();
  const b = new SyncEngine();
  a.doc.clientID = ca;
  b.doc.clientID = cb;
  a.seed(p);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  b.read(p);
  const sync = () => {
    for (let i = 0; i < 4; i++) {
      Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)), NET);
      Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)), NET);
    }
    a.read(p);
    b.read(p);
  };
  const show = (e: SyncEngine) => e.peek(p);
  const raw = (e: SyncEngine) => {
    const out: string[] = [];
    for (let it = (e.blocks.get(0).get('text') as Y.Text)._start; it; it = it.right) {
      if (it.deleted) out.push('x');
      else if (it.content instanceof Y.ContentFormat) out.push(`[${String((it.content.value as { text?: string } | null)?.text ?? it.content.value)}]`);
      else out.push((it.content as Y.ContentString).str);
    }
    return out.join(' ');
  };
  let log = '';
  const say = (...x: unknown[]) => (log += `\n       ${x.join(' ')}`);
  const cur = new Map<SyncEngine, { t: string; s: Span[] }>();
  const load = (e: SyncEngine) => cur.set(e, { t: show(e).blocks[0].text, s: groupMarks(show(e).textMarks).get('a') ?? [] });
  const push = (e: SyncEngine) => {
    const c = cur.get(e)!;
    e.pushBlocks([{ id: 'a', type: 'action', text: c.t }], new Map([['a', c.s]]));
  };
  const note = (e: SyncEngine, id: string, text: string) => {
    const c = cur.get(e)!;
    if (twoStep) {
      c.s = [{ s: 9, e: 10, k: 'footnote', n: { id, text: '' } }];
      push(e);
    }
    c.s = [{ s: 9, e: 10, k: 'footnote', n: { id, text } }];
    push(e);
  };
  const type = (e: SyncEngine, ch: string, at: number) => {
    const c = cur.get(e)!;
    const t = c.t.slice(0, at) + ch + c.t.slice(at);
    c.s = shift(c.s, c.t, t);
    c.t = t;
    push(e);
  };
  const del = (e: SyncEngine) => {
    cur.get(e)!.s = [];
    push(e);
  };
  load(a);
  load(b);
  if (before) {
    note(a, 'n1', 'Mazana');
    sync();
    load(a);
    load(b);
    del(b);
    sync();
    load(a);
    load(b);
  }
  note(a, 'n2', 'Mazana2');
  say('A po vložení   ', raw(a));
  sync();
  load(a);
  load(b);
  say('synchronizováno', raw(a), ' | B:', raw(b));
  for (let i = 0; i < 4; i++) {
    type(a, 'A', 10 + i);
    type(b, 'B', 10 + i);
  }
  say('A napsal       ', raw(a), ' | B:', raw(b));
  del(b);
  say('B smazal       ', raw(b));
  sync();
  const m = show(a).textMarks;
  const ok = !m && !show(b).textMarks;
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} klienti ${ca}/${cb}, dřív smazaná: ${before}, vložení ve dvou krocích: ${twoStep}${ok ? '' : ` got ${JSON.stringify(m)} ${show(a).blocks[0].text} raw ${raw(a)}${log}`}`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
