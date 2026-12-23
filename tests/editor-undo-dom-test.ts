// Zpět / Znovu of the script next to collaborators (#248, D-140) in the real ScriptEditor, and two clients
// with their own SyncEngine wired as the app wires them (controller.ts: a local change is pushed at once;
// a remote change = push what is shown, read, applyExternal(…, live)). Their changes are never undone; my
// steps are put onto the script as it is, or skipped whole (said). Also #249: a synopsis / colour / type a
// collaborator changed is never sent back, an element they deleted never comes back.
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } = await import('../src/cloud/engine');
const { newProject } = await import('../src/types');
const { sampleBlocks } = await import('../src/sample');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action', meta: { synopsis?: string; color?: string } = {}): Block => ({ id, type, text, ...meta });
const texts = (bs: Block[]) => bs.map((b) => `${b.id}:${b.text}`);

function editor(skipped?: () => void, change?: () => void) {
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  return new ScriptEditor(root, { change: () => change?.(), caret: () => {}, skipped });
}
/** A colleague's change of what this editor shows (as the app: live = keep the history). */
const theirs = (ed: InstanceType<typeof ScriptEditor>, fn: (bs: Block[]) => Block[]) => ed.applyExternal(fn(ed.getBlocks().map((b) => ({ ...b }))), true);
const edit = (ed: InstanceType<typeof ScriptEditor>, fn: (bs: Block[]) => Block[]) => ed.replaceBlocks(fn(ed.getBlocks().map((b) => ({ ...b }))), undefined, true);

// ---------------------------------------------------------------- one editor
{
  let skips = 0;
  const ed = editor(() => skips++);
  const start = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí u okna.'), B('d1', 'Ahoj.', 'dialogue', { synopsis: 'S' })];
  ed.load(start);
  await settle();

  // D1: a change of the project that leaves the script as it is (the Beat Board …) keeps both steps.
  edit(ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: 'Petr sedí.' } : b)));
  edit(ed, (bs) => [...bs, B('n1', 'Konec.')]);
  ed.applyExternal(ed.getBlocks(), true);
  ed.undo();
  ed.undo();
  eq('D1 an unchanged script from elsewhere: two Zpět = the start', texts(ed.getBlocks()), texts(start));
  ed.redo();
  ed.redo();
  eq('D1 … two Znovu = both steps again', texts(ed.getBlocks()), ['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí.', 'd1:Ahoj.', 'n1:Konec.']);

  // D2: their change elsewhere + their new element: Zpět undoes only mine, Znovu redoes it, theirs stay.
  theirs(ed, (bs) => {
    bs.find((b) => b.id === 'd1')!.text = 'Ahoj, Jano.';
    bs.splice(1, 0, B('t1', 'Jana vejde.'));
    return bs;
  });
  ed.undo(); // n1 away
  ed.undo(); // a1 back
  eq('D2 Zpět after their change: only mine undone', texts(ed.getBlocks()), ['s1:INT. KAVÁRNA - DEN', 't1:Jana vejde.', 'a1:Petr sedí u okna.', 'd1:Ahoj, Jano.']);
  ed.redo();
  eq('D2 Znovu: mine again, theirs stay', texts(ed.getBlocks()), ['s1:INT. KAVÁRNA - DEN', 't1:Jana vejde.', 'a1:Petr sedí.', 'd1:Ahoj, Jano.']);
  eq('D2 nothing skipped', skips, 0);

  // D5 (#249): they removed the synopsis – gone here too (never sent back by the next push).
  theirs(ed, (bs) => bs.map((b) => (b.id === 'd1' ? { id: b.id, type: b.type, text: b.text } : b)));
  eq('D5 a synopsis they removed is gone', ed.getBlocks().find((b) => b.id === 'd1')?.synopsis, undefined);

  // Skipped: they changed the very place of my step – the step is used up (said), the older one still works.
  edit(ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: 'Petr stojí.' } : b)));
  theirs(ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: 'Petr stál.' } : b)));
  ed.undo();
  eq('skipped: the text stays as they left it', ed.getBlocks().find((b) => b.id === 'a1')?.text, 'Petr stál.');
  eq('skipped: said once', skips, 1);
  ed.undo(); // the older step (a1 „Petr sedí u okna.“ -> „Petr sedí.“) meets the same place: skipped too
  eq('… an older step on the same place: skipped as well', [ed.getBlocks().find((b) => b.id === 'a1')?.text, skips], ['Petr stál.', 2]);

  // D6: read-only (viewer): nothing undone; editable again – the history works on the script as it is.
  edit(ed, (bs) => [...bs, B('r1', 'Ruka.')]);
  ed.setReadOnly(true);
  theirs(ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, text: 'INT. KAVÁRNA - NOC' } : b)));
  ed.undo();
  eq('D6 read-only: Zpět does nothing', ed.getBlocks().some((b) => b.id === 'r1'), true);
  ed.setReadOnly(false);
  ed.undo();
  eq('D6 editable again: my step undone, theirs stays', [ed.getBlocks().some((b) => b.id === 'r1'), ed.getBlocks()[0].text], [false, 'INT. KAVÁRNA - NOC']);

  // R5: typing (a synopsis typed) interrupted by their change = two steps; theirs is in neither.
  ed.setMeta('s1', { synopsis: 'A' }, 'typing');
  ed.setMeta('s1', { synopsis: 'AB' }, 'typing');
  theirs(ed, (bs) => bs.map((b) => (b.id === 'd1' ? { ...b, text: 'Ahoj, Jano!' } : b)));
  ed.setMeta('s1', { synopsis: 'ABC' }, 'typing');
  ed.undo();
  eq('R5 interrupted typing: the first Zpět goes back to before their change', ed.getBlocks()[0].synopsis, 'AB');
  ed.undo();
  eq('R5 … the second to before the typing, their text stays', [ed.getBlocks()[0].synopsis, ed.getBlocks().find((b) => b.id === 'd1')?.text], [undefined, 'Ahoj, Jano!']);

  // A history of another document shown (keepHistory false): cleared.
  edit(ed, (bs) => [...bs, B('x1', 'X')]);
  ed.applyExternal(ed.getBlocks());
  ed.undo();
  eq('another history shown: cleared', ed.getBlocks().some((b) => b.id === 'x1'), true);

  // D7: a deleted line is forgotten in the steps also after their change (both snapshots of a step).
  edit(ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, color: 'L1' } : b)));
  edit(ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, color: 'L2' } : b)));
  theirs(ed, (bs) => bs.map((b) => (b.id === 'd1' ? { ...b, text: 'Čau.' } : b)));
  ed.setMeta('s1', { color: '' });
  ed.forgetColor('L2');
  ed.forgetColor('L1');
  ed.undo();
  ed.undo();
  ed.redo();
  ed.redo();
  eq('D7 forgotten lines never come back by Zpět / Znovu', ed.getBlocks()[0].color, undefined);
}

// G4 additions: one line forgotten of two (the step's `after` cleaned too), two changes of theirs in a row,
// Znovu skipped, their change that leaves the script as it is never splits typing.
{
  let skips = 0;
  const ed = editor(() => skips++);
  ed.load([B('s1', 'INT. A', 'scene'), B('x', 'X')]);
  await settle();
  edit(ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, color: 'L1' } : b)));
  edit(ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, color: 'L2' } : b)));
  theirs(ed, (bs) => bs.map((b) => (b.id === 'x' ? { ...b, text: 'X!' } : b)));
  ed.setMeta('s1', { color: '' });
  ed.forgetColor('L2');
  ed.undo();
  eq('T2 one of two lines deleted: Zpět goes back to the other one (not skipped)', [ed.getBlocks()[0].color, skips], ['L1', 0]);

  // T3: two changes of theirs one after another before Zpět – both stay, mine is undone.
  edit(ed, (bs) => bs.map((b) => (b.id === 'x' ? { ...b, text: 'Moje X!' } : b)));
  theirs(ed, (bs) => [...bs, B('t1', 'Jejich 1')]);
  theirs(ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, text: 'INT. B' } : b)));
  ed.undo();
  eq('T3 two changes of theirs in a row: both stay, mine undone', texts(ed.getBlocks()), ['s1:INT. B', 'x:X!', 't1:Jejich 1']);

  // T6: Znovu meets their change at the same place: skipped (said), their text stays, the step used up.
  theirs(ed, (bs) => bs.map((b) => (b.id === 'x' ? { ...b, text: 'Jejich X!' } : b)));
  ed.redo();
  eq('T6 Znovu skipped: their text stays, said', [ed.getBlocks()[1].text, skips], ['Jejich X!', 1]);
  ed.redo();
  eq('T6 … the step is used up', [ed.getBlocks()[1].text, skips], ['Jejich X!', 1]);

  // N1: their change outside the script (the same script comes) never splits a typing burst.
  ed.setMeta('s1', { synopsis: 'A' }, 'typing');
  ed.applyExternal(ed.getBlocks(), true);
  ed.setMeta('s1', { synopsis: 'AB' }, 'typing');
  ed.undo();
  eq('N1 typing across their change elsewhere: one step', ed.getBlocks()[0].synopsis, undefined);
}

// D4: the caret goes back into its element by id, even with elements of theirs added above it.
{
  const ed = editor();
  ed.load([B('a', 'První.'), B('b', 'Druhý řádek.'), B('c', 'Třetí.')]);
  await settle();
  ed.focusBlockEnd('b');
  edit(ed, (bs) => bs.map((x) => (x.id === 'b' ? { ...x, text: 'Druhý řádek, změněný.' } : x)));
  theirs(ed, (bs) => [B('t1', '1'), B('t2', '2'), B('t3', '3'), ...bs]);
  ed.undo();
  const sel = window.getSelection();
  let at: string | undefined;
  for (let n: Node | null = sel?.focusNode ?? null; n; n = n.parentNode) if (n instanceof HTMLElement && n.dataset.id) {
    at = n.dataset.id;
    break;
  }
  eq('D4 the caret back in its own element', [at, ed.getBlocks().find((x) => x.id === 'b')?.text], ['b', 'Druhý řádek.']);
  // A step made without a caret in the script (from the Nástěnka …): its last caret, also by id.
  ed.focusBlockEnd('b');
  document.dispatchEvent(new Event('selectionchange'));
  window.getSelection()?.removeAllRanges();
  edit(ed, (bs) => bs.map((x) => (x.id === 'c' ? { ...x, text: 'Třetí, změněný.' } : x)));
  theirs(ed, (bs) => [B('t4', '4'), B('t5', '5'), ...bs]);
  ed.undo();
  at = undefined;
  for (let n: Node | null = window.getSelection()?.focusNode ?? null; n; n = n.parentNode) if (n instanceof HTMLElement && n.dataset.id) {
    at = n.dataset.id;
    break;
  }
  eq('D4 a step without a caret in the script: back in the last caret\'s element', [at, ed.getBlocks().find((x) => x.id === 'c')?.text], ['b', 'Třetí.']);
}

// ---------------------------------------------------------------- two clients (SyncEngine, as controller.ts)
type Eng = InstanceType<typeof SyncEngine>;
interface Client {
  name: string;
  ed: InstanceType<typeof ScriptEditor>;
  eng: Eng;
  p: Project;
  inbox: Uint8Array[];
}
function client(name: string, eng: Eng): Client {
  const c: Client = { name, eng, p: newProject(), inbox: [], ed: null as never };
  c.ed = editor(undefined, () => c.eng.pushBlocks(c.ed.getBlocks()));
  return c;
}
function wire(a: Client, b: Client) {
  a.eng.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && b.inbox.push(u));
  b.eng.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && a.inbox.push(u));
}
/** What arrived is applied, then the app's `remote` handler: push what is shown, read, show (live). */
function receive(c: Client) {
  if (!c.inbox.length) return;
  for (const u of c.inbox.splice(0)) Y.applyUpdate(c.eng.doc, u, REMOTE_ORIGIN);
  c.eng.pushBlocks(c.ed.getBlocks());
  c.p = c.eng.read({ ...c.p, blocks: c.ed.getBlocks() });
  c.ed.applyExternal(c.p.blocks, true);
}
function syncAll(a: Client, b: Client) {
  for (let i = 0; i < 10 && (a.inbox.length || b.inbox.length); i++) {
    receive(a);
    receive(b);
  }
}
async function pair(start: Block[]) {
  const a = client('A', new SyncEngine());
  const b = client('B', new SyncEngine());
  wire(a, b);
  const p = newProject(start);
  a.eng.seed(p);
  a.p = a.eng.read(p);
  a.ed.load(a.p.blocks);
  for (const u of b.inbox.splice(0)) Y.applyUpdate(b.eng.doc, u, REMOTE_ORIGIN);
  b.p = b.eng.read(newProject());
  b.ed.load(b.p.blocks);
  await settle();
  return [a, b] as const;
}
const docTexts = (c: Client) => texts(c.eng.read({ ...c.p }).blocks);
const converged = (a: Client, b: Client) => {
  const x = JSON.stringify(a.ed.getBlocks());
  return x === JSON.stringify(b.ed.getBlocks()) && JSON.stringify(docTexts(a)) === JSON.stringify(docTexts(b)) && JSON.stringify(texts(a.ed.getBlocks())) === JSON.stringify(docTexts(a));
};

{
  const start = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí u okna.'), B('c1', 'PETR', 'character'), B('d1', 'Ahoj.', 'dialogue')];
  const [A, Bc] = await pair(start);
  eq('C0 both show the seed', [texts(A.ed.getBlocks()), texts(Bc.ed.getBlocks())], [texts(start), texts(start)]);

  // C1: A writes in a1, B in d1 at the same time; A undoes – a1 back, d1 keeps B's text, both agree.
  edit(A.ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: 'Petr tiše sedí u okna.' } : b)));
  edit(Bc.ed, (bs) => bs.map((b) => (b.id === 'd1' ? { ...b, text: 'Ahoj, Jano.' } : b)));
  syncAll(A, Bc);
  A.ed.undo();
  syncAll(A, Bc);
  eq('C1 A\'s Zpět: only A\'s change undone, in both', [texts(A.ed.getBlocks()), converged(A, Bc)], [['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí u okna.', 'c1:PETR', 'd1:Ahoj, Jano.'], true]);

  // C2: the same element, different places: A prepends, B appends; A undoes – B's ending stays.
  edit(A.ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: `Ráno ${b.text}` } : b)));
  syncAll(A, Bc);
  edit(Bc.ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: `${b.text} Čeká.` } : b)));
  syncAll(A, Bc);
  A.ed.undo();
  syncAll(A, Bc);
  eq('C2 same element, other place: A\'s part undone, B\'s stays', [A.ed.getBlocks()[1].text, converged(A, Bc)], ['Petr sedí u okna. Čeká.', true]);

  // C4: A undoes before B's change arrives (offline queue), then everything is delivered.
  edit(A.ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, text: 'INT. KAVÁRNA - NOC' } : b)));
  syncAll(A, Bc);
  edit(Bc.ed, (bs) => bs.map((b) => (b.id === 's1' ? { ...b, text: `${b.text} (FLASHBACK)` } : b)));
  A.ed.undo(); // B's change not here yet
  syncAll(A, Bc);
  // Both changes are at the same place of the shared text, made at the same time: the CRDT keeps both (their
  // order is its own – as for any two people typing there at once), nothing is lost.
  const s1 = A.ed.getBlocks()[0].text;
  eq('C4 Zpět before their change arrived: both kept, both agree', [s1.includes('DEN'), s1.includes(' (FLASHBACK)'), s1.includes('NOC'), converged(A, Bc)], [true, true, false, true]);

  // C5: B deletes an element A changed; A's Zpět never brings it back.
  edit(A.ed, (bs) => bs.map((b) => (b.id === 'c1' ? { ...b, text: 'PETR (V.O.)' } : b)));
  syncAll(A, Bc);
  edit(Bc.ed, (bs) => bs.filter((b) => b.id !== 'c1'));
  syncAll(A, Bc);
  A.ed.undo();
  syncAll(A, Bc);
  eq('C5 deleted by B: never back', [A.ed.getBlocks().some((b) => b.id === 'c1'), converged(A, Bc)], [false, true]);

  // C6: A adds an element, B writes into it, A undoes – B's text stays.
  edit(A.ed, (bs) => [...bs, B('n1', 'Konec scény.')]);
  syncAll(A, Bc);
  edit(Bc.ed, (bs) => bs.map((b) => (b.id === 'n1' ? { ...b, text: `${b.text} Tma.` } : b)));
  syncAll(A, Bc);
  A.ed.undo();
  syncAll(A, Bc);
  eq('C6 A\'s new element with B\'s text: stays', [A.ed.getBlocks().find((b) => b.id === 'n1')?.text, converged(A, Bc)], ['Konec scény. Tma.', true]);

  // G4 C1: A splits a line (Enter), B deletes the new line, A's Zpět: skipped – the deleted sentence never back.
  edit(A.ed, (bs) => bs.flatMap((b) => (b.id === 'a1' ? [{ ...b, text: 'Petr sedí' }, B('sp', ' u okna. Čeká.')] : [b])));
  syncAll(A, Bc);
  edit(Bc.ed, (bs) => bs.filter((b) => b.id !== 'sp'));
  syncAll(A, Bc);
  A.ed.undo();
  syncAll(A, Bc);
  eq('C1 split undone after they deleted the new line: skipped, their deletion stays', [A.ed.getBlocks().find((b) => b.id === 'a1')?.text, A.ed.getBlocks().some((b) => b.id === 'sp'), converged(A, Bc)], ['Petr sedí', false, true]);

  // T4: A deletes an element (sent), then Zpět with nothing read in between – back in both documents.
  edit(A.ed, (bs) => bs.filter((b) => b.id !== 's1'));
  syncAll(A, Bc);
  A.ed.undo();
  syncAll(A, Bc);
  eq('T4 my deletion undone: the element back in both', [Bc.ed.getBlocks()[0].id, docTexts(Bc)[0], converged(A, Bc)], ['s1', A.ed.getBlocks().map((b) => `${b.id}:${b.text}`)[0], true]);

  // #249: B changes a type, a synopsis and a colour; A shows a stale state when it pushes – never sent back.
  edit(Bc.ed, (bs) => bs.map((b) => (b.id === 'd1' ? { ...b, type: 'action', synopsis: 'Nová', color: 'L' } : b)));
  syncAll(A, Bc);
  eq('#249 B\'s type / synopsis / colour reach A and stay in both', [A.ed.getBlocks().find((b) => b.id === 'd1'), converged(A, Bc)], [{ id: 'd1', type: 'action', text: 'Ahoj, Jano.', synopsis: 'Nová', color: 'L' }, true]);
  edit(Bc.ed, (bs) => bs.map((b) => (b.id === 'd1' ? { id: b.id, type: 'dialogue', text: b.text } : b)));
  syncAll(A, Bc);
  eq('#249 B removes them: removed in both', [A.ed.getBlocks().find((b) => b.id === 'd1'), converged(A, Bc)], [{ id: 'd1', type: 'dialogue', text: 'Ahoj, Jano.' }, true]);
  // No ping-pong: after the sync nothing more is sent.
  eq('#249 nothing more to send', [A.inbox.length, Bc.inbox.length], [0, 0]);
  // B deletes an element while A pushes a structural change on a state that still shows it.
  edit(Bc.ed, (bs) => bs.filter((b) => b.id !== 'a1'));
  for (const u of A.inbox.splice(0)) Y.applyUpdate(A.eng.doc, u, REMOTE_ORIGIN); // arrived, not shown yet
  A.eng.pushBlocks([...A.ed.getBlocks(), B('z1', 'Nový.')]); // A's Enter on the stale state
  A.p = A.eng.read({ ...A.p, blocks: A.ed.getBlocks() });
  A.ed.applyExternal(A.p.blocks, true);
  syncAll(A, Bc);
  eq('#249 an element B deleted never comes back by A\'s structural push', [A.ed.getBlocks().some((b) => b.id === 'a1'), Bc.ed.getBlocks().some((b) => b.id === 'z1'), converged(A, Bc)], [false, true, true]);
}

// F2: seeded fuzz of two clients. Each writes only its own characters (A U+F000…, B U+E000…), deletes only
// its own characters or elements with nobody's characters, undoes / redoes, partial syncs. After every
// Zpět / Znovu of a client, every character of the other one it showed before is still shown; at the end
// both converge with their documents.
{
  let seed = 249;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor(seed / 65536) % n);
  const own = (c: Client) => (c.name === 'A' ? /[\uF000-\uFFFF]/ : /[\uE000-\uEFFF]/);
  const othersChars = (c: Client, of: Client) => (c.ed.getBlocks().map((b) => b.text).join('').match(new RegExp(own(of).source, 'g')) ?? []).sort().join('');
  let next = { A: 0xf000, B: 0xe000 };
  let bad = 0;
  let undos = 0;
  let checks = 0;
  for (let round = 0; round < 12; round++) {
    const [A, Bc] = await pair(sampleBlocks().slice(0, 8));
    const both = [A, Bc];
    for (let k = 0; k < 40; k++) {
      const c = both[rnd(2)];
      const other = c === A ? Bc : A;
      const op = rnd(10);
      if (op < 4) {
        const ch = () => String.fromCharCode(next[c.name as 'A' | 'B']++);
        edit(c.ed, (bs) => {
          const b = bs[rnd(bs.length)];
          const p = rnd(b.text.length + 1);
          b.text = b.text.slice(0, p) + ch() + ch() + b.text.slice(p);
          return bs;
        });
      } else if (op === 4) {
        edit(c.ed, (bs) => {
          const b = bs[rnd(bs.length)];
          const m = b.text.match(own(c));
          if (m && m.index !== undefined) b.text = b.text.slice(0, m.index) + b.text.slice(m.index + 1);
          return bs;
        });
      } else if (op === 5) {
        edit(c.ed, (bs) => {
          bs.splice(rnd(bs.length + 1), 0, B(`${c.name}${round}-${k}`, String.fromCharCode(next[c.name as 'A' | 'B']++)));
          return bs;
        });
      } else if (op === 6) {
        edit(c.ed, (bs) => {
          const free = bs.filter((b) => !/[\uE000-\uFFFF]/.test(b.text));
          if (free.length > 1) bs.splice(bs.indexOf(free[rnd(free.length)]), 1);
          return bs;
        });
      } else if (op < 9) {
        const before = othersChars(c, other);
        if (op === 7) c.ed.undo();
        else c.ed.redo();
        undos++;
        const after = othersChars(c, other);
        // Every character of the other one shown before is shown after (as a multiset).
        let i = 0;
        for (const ch of before) {
          const j = after.indexOf(ch, i);
          if (j < 0) {
            bad++;
            break;
          }
          i = j + 1;
        }
        checks++;
      } else if (rnd(2)) receive(c);
      else syncAll(A, Bc);
    }
    syncAll(A, Bc);
    if (!converged(A, Bc)) bad++;
    if (new Set(A.ed.getBlocks().map((b) => b.id)).size !== A.ed.getBlocks().length) bad++;
  }
  eq('F2 two clients: no Zpět / Znovu removes the other\'s characters, both converge', bad, 0);
  eq('F2 really exercised', [undos > 50, checks === undos], [true, true]);
}

// ---------------------------------------------------------------- #520: Zpět with nothing to undo is reported
{
  let empty = 0;
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  const ed = new ScriptEditor(root, { change: () => {}, caret: () => {}, nothingToUndo: () => empty++ });
  ed.load([B('s1', 'INT. ARCHIV - DEN', 'scene'), B('a1', 'Hana čte dopis.')]);
  await settle();
  ed.undo();
  eq('#520 nothing to undo in the script: the app is told (it says where the change is undone)', empty, 1);
  edit(ed, (bs) => bs.map((b) => (b.id === 'a1' ? { ...b, text: 'Hana čte.' } : b)));
  ed.undo();
  eq('#520 a step undone: nothing reported', [empty, texts(ed.getBlocks())], [1, ['s1:INT. ARCHIV - DEN', 'a1:Hana čte dopis.']]);
  ed.undo();
  eq('#520 … then nothing left: reported again', empty, 2);
  root.contentEditable = 'false';
  ed.undo();
  eq('#520 read-only: no Zpět, nothing reported', empty, 2);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
