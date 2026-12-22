// Zpět / Znovu next to collaborators (#248, D-140): the pure rebase of a step. base = the script right
// after the step, mine = before it (what Zpět goes back to), theirs = the script now (base + collaborators).
// A step is put back only where it still applies; anything that meets a collaborator's change skips it whole.
import { mergeText, rebaseStep, sameBlocks } from '../src/undorebase';
import { cpuMs } from './cputime';
import type { Block } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action', meta: { synopsis?: string; color?: string } = {}): Block => ({ id, type, text, ...meta });
const freeze = <T>(x: T): T => {
  if (x && typeof x === 'object') {
    Object.freeze(x);
    for (const v of Object.values(x)) freeze(v);
  }
  return x;
};
const show = (r: Block[] | null) => (r ? r.map((b) => `${b.id}:${b.type[0]}:${b.text}${b.synopsis ? `|s=${b.synopsis}` : ''}${b.color ? `|c=${b.color}` : ''}`) : null);

// --- text of one element
eq('U1 text: unchanged by me -> theirs', mergeText('abc', 'abc', 'abXc'), 'abXc');
eq('U1 text: unchanged by them -> mine', mergeText('abc', 'ab', 'abc'), 'ab');
eq('U1 text: both the same -> that', mergeText('abc', 'ab', 'ab'), 'ab');
eq('U2 text: different places -> both', mergeText('Petr sedí u okna.', 'Petr sedí.', 'Petr tiše sedí u okna.'), 'Petr tiše sedí.');
eq('U2 text: theirs after mine', mergeText('Ahoj, Jano', 'Ahoj', 'Ahoj, Jano!'), null); // the deletion reaches the end: touches
eq('U2 text: theirs far after mine', mergeText('ab cd ef', 'cd ef', 'ab cd efX'), 'cd efX');
eq('U3 text: overlap -> null (skipped)', mergeText('Ahoj Petře', 'Ahoj Jano', 'Ahoj pane Petře'), null);
eq('U4 text: inserts at the same place -> null', mergeText('AB', 'AxB', 'AyB'), null);
eq('U4 text: my deletion ends where they inserted -> null (touch)', mergeText('abcdef', 'abef', 'abcdYef'), null);
eq('U4 text: my insert right before their change, not touching', mergeText('abcdef', 'aXbcdef', 'abcdeZ'), 'aXbcdeZ');
// U14: never half of an emoji (a surrogate pair) – the region is widened to whole code points.
{
  const r = mergeText('a😀b', 'a😃b', 'a😀bX');
  eq('U14 emoji: mine changed the emoji, theirs appended', r, 'a😃bX');
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  eq('U14 emoji: no lone surrogate', lone.test(r ?? ''), false);
  eq('U14 emoji: the same emoji changed by both -> null', mergeText('a😀b', 'a😃b', 'a😄b'), null);
}

// --- whole scripts
const base = freeze([B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí u okna.'), B('d1', 'Ahoj.', 'dialogue')]);
eq('U1 no collaborator change -> exactly mine', show(rebaseStep(base, [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí.')], base)), ['s1:s:INT. KAVÁRNA - DEN', 'a1:a:Petr sedí.']);
eq('U1 the step changed nothing -> theirs', show(rebaseStep(base, base, [B('s1', 'X', 'scene')])), ['s1:s:X']);
{
  const mine = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí.'), B('d1', 'Ahoj.', 'dialogue')];
  const theirs = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí u okna.'), B('n1', 'Jana vejde.'), B('d1', 'Ahoj, Jano.', 'dialogue')];
  eq('U5 their new element stays, their text elsewhere stays, mine undone', show(rebaseStep(base, mine, theirs)), ['s1:s:INT. KAVÁRNA - DEN', 'a1:a:Petr sedí.', 'n1:a:Jana vejde.', 'd1:d:Ahoj, Jano.']);
}
{
  // My step deleted a1 (mine has it); they changed d1 meanwhile.
  const after = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('d1', 'Ahoj.', 'dialogue')];
  const theirs = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('d1', 'Ahoj!', 'dialogue')];
  eq('U7 deleted by me: back in its place', show(rebaseStep(after, base, theirs)), ['s1:s:INT. KAVÁRNA - DEN', 'a1:a:Petr sedí u okna.', 'd1:d:Ahoj!']);
  // They deleted the element before it as well: after the nearest one still there.
  eq('U7 deleted by me, its predecessor deleted by them: at the start', show(rebaseStep(after, base, [B('d1', 'Ahoj.', 'dialogue')])), ['a1:a:Petr sedí u okna.', 'd1:d:Ahoj.']);
}
{
  // They deleted an element: never brought back; if my step changed it, the step can't be applied.
  const theirs = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('d1', 'Ahoj.', 'dialogue')];
  eq('U6 deleted by them, untouched by the step: stays deleted', show(rebaseStep(base, [B('s1', 'INT. KAVÁRNA - NOC', 'scene'), B('a1', 'Petr sedí u okna.'), B('d1', 'Ahoj.', 'dialogue')], theirs)), ['s1:s:INT. KAVÁRNA - NOC', 'd1:d:Ahoj.']);
  eq('U6 deleted by them, changed by the step: skipped whole', rebaseStep(base, [B('s1', 'INT. KAVÁRNA - NOC', 'scene'), B('a1', 'Petr sedí.'), B('d1', 'Ahoj.', 'dialogue')], theirs), null);
}
{
  // My step added n1 (Zpět removes it) – unless they wrote into it.
  const after = [...base, B('n1', 'Nový řádek.')];
  eq('U8 added by me, untouched: removed', show(rebaseStep(after, base, [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí u okna!'), B('d1', 'Ahoj.', 'dialogue'), B('n1', 'Nový řádek.')])), ['s1:s:INT. KAVÁRNA - DEN', 'a1:a:Petr sedí u okna!', 'd1:d:Ahoj.']);
  eq('U8 added by me, they wrote into it: skipped whole', rebaseStep(after, base, [...base, B('n1', 'Nový řádek. Jejich.')]), null);
}
{
  // U9: Enter split a1 into a1 + a2; Zpět joins them again.
  const after = [B('a1', 'Petr sedí'), B('a2', ' u okna.')];
  const mine = [B('a1', 'Petr sedí u okna.')];
  eq('U9 split, they wrote into the first part elsewhere: joined with their text', show(rebaseStep(after, mine, [B('a1', 'Petr tiše sedí'), B('a2', ' u okna.')])), ['a1:a:Petr tiše sedí u okna.']);
  eq('U9 split, they deleted the new part: skipped (their deletion never undone)', rebaseStep(after, mine, [B('a1', 'Petr sedí')]), null);
  eq('U9 an empty element of the step deleted by them: applied', show(rebaseStep([B('a1', 'Petr'), B('e', '')], [B('a1', 'Petr')], [B('a1', 'Petr!')])), ['a1:a:Petr!']);
  eq('U9 split, they wrote into the new part: skipped (never twice)', rebaseStep(after, mine, [B('a1', 'Petr sedí'), B('a2', ' u okna. Čeká.')]), null);
  // Backspace joined a1 + a2; Zpět splits again – their text in the part that stays in a1 is kept.
  eq('U9 join, they wrote before the join: split with their text', show(rebaseStep(mine, after, [B('a1', 'Pan Petr sedí u okna.')])), ['a1:a:Pan Petr sedí', 'a2:a: u okna.']);
  eq('U9 join, they wrote into the joined part: skipped', rebaseStep(mine, after, [B('a1', 'Petr sedí u okna. Čeká.')]), null);
}
{
  // U10 / U11: fields one by one.
  const b = [B('x', 'TEXT', 'action', { synopsis: 'S', color: 'a' })];
  eq('U10 my type + their text', show(rebaseStep(b, [B('x', 'TEXT', 'character', { synopsis: 'S', color: 'a' })], [B('x', 'TEXTX', 'action', { synopsis: 'S', color: 'a' })])), ['x:c:TEXTX|s=S|c=a']);
  eq('U10 both changed the type: skipped', rebaseStep(b, [B('x', 'TEXT', 'character', { synopsis: 'S', color: 'a' })], [B('x', 'TEXT', 'dialogue', { synopsis: 'S', color: 'a' })]), null);
  eq('U11 my synopsis + their colour', show(rebaseStep(b, [B('x', 'TEXT', 'action', { synopsis: 'Moje', color: 'a' })], [B('x', 'TEXT', 'action', { synopsis: 'S', color: 'b' })])), ['x:a:TEXT|s=Moje|c=b']);
  eq('U11 their removed synopsis stays removed', show(rebaseStep(b, [B('x', 'TEXT', 'action', { synopsis: 'S', color: 'z' })], [B('x', 'TEXT', 'action', { color: 'a' })])), ['x:a:TEXT|c=z']);
  eq('U11 my removed colour comes back, theirs untouched', show(rebaseStep([B('x', 'T')], [B('x', 'T', 'action', { color: 'a' })], [B('x', 'T', 'action', { synopsis: 'N' })])), ['x:a:T|s=N|c=a']);
}
{
  // T5: a field they put back to what the step goes back to: applied; an element in mine and theirs only.
  eq('T5 their value = the step\'s target: applied', show(rebaseStep([B('x', 'T', 'action', { color: 'b' })], [B('x', 'T', 'action', { color: 'a' })], [B('x', 'T2', 'action', { color: 'a' })])), ['x:a:T2|c=a']);
  eq('T5 not in base, the same in mine and theirs: kept', show(rebaseStep([B('a', '1')], [B('a', '1'), B('m', 'M')], [B('a', '1x'), B('m', 'M')])), ['a:a:1x', 'm:a:M']);
  eq('T5 not in base, different in mine and theirs: skipped', rebaseStep([B('a', '1')], [B('a', '1'), B('m', 'M')], [B('a', '1x'), B('m', 'N')]), null);
  // U12: order.
  const b = [B('a', '1'), B('b', '2'), B('c', '3')];
  eq('U12 I reordered, they added: my order + their element after its predecessor', show(rebaseStep(b, [B('c', '3'), B('a', '1'), B('b', '2')], [B('a', '1'), B('n', 'N'), B('b', '2'), B('c', '3')])), ['c:a:3', 'a:a:1', 'n:a:N', 'b:a:2']);
  eq('U12 they reordered, my text: their order', show(rebaseStep(b, [B('a', '1x'), B('b', '2'), B('c', '3')], [B('c', '3'), B('b', '2'), B('a', '1')])), ['c:a:3', 'b:a:2', 'a:a:1x']);
  eq('U12 both reordered: skipped', rebaseStep(b, [B('b', '2'), B('a', '1'), B('c', '3')], [B('c', '3'), B('a', '1'), B('b', '2')]), null);
}
{
  // U13 / U15: inputs never changed, never thrown, duplicated ids = skipped.
  const b = freeze([B('a', 'x', 'action', { color: 'c' })]);
  const m = freeze([B('a', 'y')]);
  const t = freeze([B('a', 'x', 'action', { color: 'c' }), B('n', 'n')]);
  let r: Block[] | null = null;
  let threw = false;
  try {
    r = rebaseStep(b, m, t);
  } catch {
    threw = true;
  }
  eq('U13 frozen inputs: no throw', threw, false);
  eq('U13 result', show(r), ['a:a:y', 'n:a:n']);
  eq('U13 the result shares no objects with the inputs', r?.some((x) => t.includes(x) || m.includes(x)), false);
  eq('U15 duplicated ids: skipped', rebaseStep(b, m, [B('a', 'x'), B('a', 'z')]), null);
  eq('U15 empty theirs: their deletion stays', show(rebaseStep([B('a', 'x')], [B('a', 'x'), B('b', 'y')], [])), ['b:a:y']);
  eq('sameBlocks: meta counts', sameBlocks([B('a', 'x', 'action', { synopsis: 's' })], [B('a', 'x')]), false);
}

// --- F1: seeded fuzz. My characters are U+F000…, theirs U+E000… (all distinct), so where every one is
// can be told. Invariants: (I2) every character of theirs that is in `theirs` is in the result;
// (I3) an element they deleted never comes back; (I4) unique ids; (I6) deterministic, inputs unchanged;
// (I7) when the step and their change touch different elements, the result is exactly theirs with my
// elements put back.
{
  let seed = 248;
  // The high bits (an LCG's low bits repeat with a short period).
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor(seed / 65536) % n);
  let myCh = 0xf000;
  let thCh = 0xe000;
  let applied = 0;
  let skipped = 0;
  let bad = 0;
  const editText = (t: string, ch: () => string) => {
    const p = rnd(t.length + 1);
    if (t.length && rnd(3) === 0) return t.slice(0, p) + t.slice(Math.min(t.length, p + 1 + rnd(3)));
    return t.slice(0, p) + ch() + ch() + t.slice(p);
  };
  const mutate = (list: Block[], who: 'me' | 'them', only?: Set<string>): Block[] => {
    const out = list.map((b) => ({ ...b }));
    const ch = () => String.fromCharCode(who === 'me' ? myCh++ : thCh++);
    const n = 1 + rnd(3);
    for (let k = 0; k < n; k++) {
      const pool = out.filter((b) => !only || only.has(b.id));
      const op = rnd(6);
      if (op <= 2 && pool.length) {
        const b = pool[rnd(pool.length)];
        b.text = editText(b.text, ch);
      } else if (op === 3) {
        const at = rnd(out.length + 1);
        out.splice(at, 0, B(`${who}${myCh}-${thCh}-${k}`, ch() + ch()));
      } else if (op === 4 && pool.length > 1) {
        const b = pool[rnd(pool.length)];
        out.splice(out.indexOf(b), 1);
      } else if (op === 5 && who === 'me' && pool.length && rnd(2)) {
        // Enter (split) or Backspace at the start of the next element (join).
        const b = pool[rnd(pool.length)];
        const i = out.indexOf(b);
        if (rnd(2) && b.text.length > 1) {
          const p = 1 + rnd(b.text.length - 1);
          out.splice(i + 1, 0, B(`split${myCh}-${k}`, b.text.slice(p)));
          b.text = b.text.slice(0, p);
          ch();
        } else if (i + 1 < out.length && (!only || only.has(out[i + 1].id))) {
          b.text += out[i + 1].text;
          out.splice(i + 1, 1);
        }
      } else if (pool.length) {
        const b = pool[rnd(pool.length)];
        b.type = (['action', 'character', 'dialogue'] as const)[rnd(3)];
      }
    }
    return out;
  };
  for (let it = 0; it < 1500; it++) {
    const start: Block[] = [];
    // Every character of the start unique (U+A000…): where each one is can be told.
    let sc = 0xa000;
    for (let i = 0; i < 2 + rnd(5); i++) start.push(B(`b${i}`, Array.from({ length: 4 + rnd(8) }, () => String.fromCharCode(sc++)).join('')));
    // The step: before = mine, after = base. Disjoint variant: the step and theirs touch different elements.
    const disjoint = rnd(2) === 0;
    const mineIds = new Set(start.filter((_, i) => i % 2 === 0).map((b) => b.id));
    const theirIds = new Set(start.filter((_, i) => i % 2 === 1).map((b) => b.id));
    const before = start;
    const after = mutate(before, 'me', disjoint ? mineIds : undefined);
    const theirs = mutate(after, 'them', disjoint ? theirIds : undefined);
    const snap = JSON.stringify([before, after, theirs]);
    const r = rebaseStep(after, before, theirs);
    const r2 = rebaseStep(after, before, theirs);
    if (JSON.stringify(r) !== JSON.stringify(r2) || JSON.stringify([before, after, theirs]) !== snap) bad++;
    if (!r) {
      skipped++;
      continue;
    }
    applied++;
    const all = r.map((b) => b.text).join('\n');
    const theirChars = theirs.map((b) => b.text).join('\n').match(/[\uE000-\uEFFF]/g) ?? [];
    if (theirChars.some((c) => !all.includes(c))) bad++; // I2
    const gone = after.filter((b) => !theirs.some((x) => x.id === b.id)).map((b) => b.id);
    if (r.some((b) => gone.includes(b.id) && !before.some((x) => x.id === b.id && x.text === b.text))) bad++; // I3 (unless mine)
    if (new Set(r.map((b) => b.id)).size !== r.length) bad++; // I4
    // I8: a character they deleted (in base, not in theirs) never comes back.
    const theirAll = theirs.map((b) => b.text).join('');
    if ([...after.map((b) => b.text).join('')].some((c) => !theirAll.includes(c) && all.includes(c))) bad++;
    // I5: the step's own characters (U+F000…) never stay after Zpět where the step put them.
    const afterMine = after.map((b) => b.text).join('').match(/[\uF000-\uFFFF]/g) ?? [];
    if (afterMine.some((c) => all.includes(c))) bad++;
    // I7 (exact oracle): only my elements changed by the step, only theirs by them, no structure change.
    if (disjoint && before.length === after.length && after.length === theirs.length && before.every((b, i) => b.id === after[i].id && after[i].id === theirs[i].id)) {
      const expect = theirs.map((t, i) => (mineIds.has(t.id) ? before[i] : t));
      if (!sameBlocks(r, expect)) bad++;
    }
  }
  eq('F1 fuzz: every invariant holds', bad, 0);
  eq('F1 fuzz: both outcomes happen (applied and skipped)', [applied > 100, skipped > 100], [true, true]);
}

// P1: a long script (about 3000 elements of the sample, new ids) – 300 steps undone one after another, each
// with a collaborator's change since: bounded generously (the render of the editor costs more than this).
{
  const { sampleBlocks } = await import('../src/sample');
  const big: Block[] = [];
  for (let i = 0; big.length < 3000; i++) for (const b of sampleBlocks()) big.push({ ...b, id: `${b.id}-${i}` });
  let cur = big;
  const t0 = cpuMs();
  let ok = 0;
  for (let k = 0; k < 300; k++) {
    const i = (k * 7) % big.length;
    const mine = cur;
    const after = cur.map((b, j) => (j === i ? { ...b, text: `${b.text} moje` } : b));
    const theirs = after.map((b, j) => (j === (i + 1) % big.length ? { ...b, text: `${b.text} jejich` } : b));
    const r = rebaseStep(after, mine, theirs);
    if (r && r[i].text === mine[i].text && r[(i + 1) % big.length].text.endsWith(' jejich')) ok++;
    cur = theirs;
  }
  const ms = cpuMs() - t0;
  console.log(`     P1: 300 steps × ${big.length} elements in ${ms.toFixed(0)} ms`);
  eq('P1 300 steps of a long script: all applied', ok, 300);
  eq('P1 … within 5 s (generous)', ms < 5000, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
