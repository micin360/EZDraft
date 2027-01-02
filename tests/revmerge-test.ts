// The colours of revisions stay on their words when two versions of a file are merged (#846): one of them deletes, marks or
// writes text, the other writes in the same paragraph before or after it. Both orders; random edits against a model.
import { merge3 } from '../src/local/merge';
import { applyEdit, carryEdit, mergeRevisions } from '../src/revisions';
import { newProject, type Block, type BlockRevision, type Project } from '../src/types';
import { rndFrom } from './rnd';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const TEXT = 'Petr vaří oběd a Jana tiše spí vedle.';
const project = (text: string, br?: BlockRevision): Project => {
  const p = newProject([B('s', 'INT. BYT - DEN', 'scene'), B('a', text), B('z', 'Konec.')]);
  p.revisions = { active: false, current: 'r3', list: ['r1', 'r2', 'r3'].map((id, i) => ({ id, name: id, date: '', colorIndex: i + 1, locked: i < 2 })), marks: br ? { a: clone(br) } : {} };
  return p;
};
/** A word of the paragraph replaced, its marks following as in the editor. */
const edit = (p: Project, word: string, by: string, rev: string | null = null): Project => {
  const q = clone(p);
  const b = q.blocks[1];
  const at = b.text.indexOf(word);
  const text = b.text.slice(0, at) + by + b.text.slice(at + word.length);
  const br = applyEdit(q.revisions.marks.a, b.text, text, rev);
  if (br) q.revisions.marks.a = br;
  else delete q.revisions.marks.a;
  b.text = text;
  return q;
};
/** The coloured pieces of the paragraph. */
const colours = (p: Project) => {
  const br = p.revisions.marks.a;
  const t = p.blocks.find((b) => b.id === 'a')!.text;
  return [t, ...[...(br?.m ?? [])].sort((x, y) => x[0] - y[0]).map(([a, b, r]) => `${r}:${t.slice(a, b)}`), ...(br?.l ? [`*${br.l}`] : [])];
};
const span = (w: string, r: string): [number, number, string] => [TEXT.indexOf(w), TEXT.indexOf(w) + w.length, r];
const base = project(TEXT, { m: [span('oběd', 'r1'), span('tiše', 'r2')] });
const both = (name: string, x: Project, y: Project, want: string[], b = base) => {
  eq(name, colours(merge3(b, x, y).project), want);
  eq(`${name} (the other way round)`, colours(merge3(b, y, x).project), want);
};

both('a coloured word deleted, the other one writes before it', edit(base, 'oběd ', ''), edit(base, 'Petr', 'Starý Petr'), ['Starý Petr vaří a Jana tiše spí vedle.', 'r2:tiše']);
both('… writes after all of it', edit(base, 'oběd ', ''), edit(base, 'vedle', 'vedle v pokoji'), ['Petr vaří a Jana tiše spí vedle v pokoji.', 'r2:tiše']);
both('… writes between the coloured words', edit(base, 'oběd ', ''), edit(base, 'Jana', 'malá Jana'), ['Petr vaří a malá Jana tiše spí vedle.', 'r2:tiše']);
both('… and writes with the mode on', edit(base, 'oběd ', ''), edit(base, 'Petr', 'Starý Petr', 'r3'), ['Starý Petr vaří a Jana tiše spí vedle.', 'r3:Starý ', 'r2:tiše']);
both('both write before the coloured words', edit(base, 'Petr', 'Starý Petr', 'r3'), edit(base, 'vaří', 'vaří dobrý', 'r3'), ['Starý Petr vaří dobrý oběd a Jana tiše spí vedle.', 'r3:Starý ', 'r3:dobrý ', 'r1:oběd', 'r2:tiše']);
both('both delete a coloured word', edit(base, 'oběd ', ''), edit(base, 'tiše ', ''), ['Petr vaří a Jana spí vedle.']);
both('one writes on both sides of them', edit(edit(base, 'Petr', 'Starý Petr'), 'vedle', 'vedle v pokoji'), edit(base, 'Jana ', ''), ['Starý Petr vaří oběd a tiše spí vedle v pokoji.', 'r1:oběd', 'r2:tiše']);
both('a deletion flags the line, the other one writes before it', edit(base, 'vedle', '', 'r3'), edit(base, 'Petr', 'Starý Petr'), ['Starý Petr vaří oběd a Jana tiše spí .', 'r1:oběd', 'r2:tiše', '*r3']);
{
  const marked = clone(base);
  marked.revisions.marks.a.m.push(span('Petr', 'r3'));
  both('marked by hand, the other one deletes another word', marked, edit(base, 'oběd ', ''), ['Petr vaří a Jana tiše spí vedle.', 'r3:Petr', 'r2:tiše']);
  const off = clone(base);
  off.revisions.marks.a.m = off.revisions.marks.a.m.filter((x) => x[2] !== 'r2');
  both('a colour taken off, the other one writes before it', off, edit(base, 'Petr', 'Starý Petr'), ['Starý Petr vaří oběd a Jana tiše spí vedle.', 'r1:oběd']);
  const other = clone(base);
  other.revisions.marks.a.m = [span('oběd', 'r3'), span('tiše', 'r2')];
  const third = clone(base);
  third.revisions.marks.a.m = [span('oběd', 'r2'), span('tiše', 'r2')];
  const r = [merge3(base, other, third), merge3(base, third, other)].map((x) => colours(x.project));
  eq('one word marked differently by both: one of the two, the rest stays', r.map((x) => [x.length, x[2]]), [[3, 'r2:tiše'], [3, 'r2:tiše']]);
}
eq('two places edited at once: the colour between them stays', [carryEdit({ m: [[4, 8, 'r1']], l: 'r2' }, 'jde Petr sám', 'on jde Petr úplně sám')], [{ m: [[7, 11, 'r1']], l: 'r2' }]);
for (const wins of ['local', 'remote'] as const) {
  const of = (r: string) => ({ text: 'ano', br: { m: [[0, 3, r]], l: r } as BlockRevision });
  eq(`only one of the two changed the colour: that one counts (${wins})`, [mergeRevisions(of('r1'), of('r3'), of('r1'), 'ano', wins), mergeRevisions(of('r1'), of('r1'), of('r3'), 'ano', wins)], [of('r3').br, of('r3').br]);
  eq(`both changed it: ${wins}`, mergeRevisions(of('r1'), of('r2'), of('r3'), 'ano', wins), of(wins === 'local' ? 'r2' : 'r3').br);
}
eq('nothing left: no marks', mergeRevisions({ text: 'ano', br: { m: [[0, 3, 'r1']] } }, { text: '', br: undefined }, { text: 'ano', br: undefined }, '', 'local'), undefined);

// Every word is there once: where its colour belongs is known.
{
  // (Neighbours begin with different letters: which one was deleted is known.)
  const WORDS = 'Petr vaří oběd zatím Jana tiše spí vedle doma malém rohu pod oknem'.split(' ');
  const wrong: string[] = [];
  let n = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const int = rndFrom(seed);
    const col = new Map(WORDS.filter(() => !int(3)).map((w) => [w, `r${1 + int(2)}`]));
    const text = WORDS.join(' ');
    const at = (w: string): [number, number] => [` ${text} `.indexOf(` ${w} `), ` ${text} `.indexOf(` ${w} `) + w.length];
    const b = project(text, { m: [...col].map(([w, r]) => [...at(w), r]) });
    const gone = new Set<string>();
    const made = new Map<string, string>();
    // (Each side has every other word: what both change at one place is a conflict, not this.)
    const side = (k: number) => {
      let p = b;
      for (let i = 1 + int(3); i > 0; i--) {
        const w = WORDS[1 + k * 6 + int(5)];
        if (gone.has(w) || made.has(w)) continue;
        if (int(2)) {
          gone.add(w);
          p = edit(p, `${w} `, '');
        } else {
          made.set(w, `nov${k}${i}`);
          p = edit(p, `${w} `, `${w} nov${k}${i} `, 'r3');
        }
      }
      return p;
    };
    const [x, y] = [side(0), side(1)];
    const words = WORDS.filter((w) => !gone.has(w)).flatMap((w) => (made.has(w) ? [w, made.get(w)!] : [w]));
    const want = words.map((w) => `${w}:${w.startsWith('nov') ? 'r3' : (col.get(w) ?? '')}`).join(' ');
    for (const m of [merge3(b, x, y).project, merge3(b, y, x).project]) {
      const t = m.blocks[1].text;
      if (t !== words.join(' ')) continue;
      n++;
      let i = 0;
      const got = t.split(' ').map((w) => {
        const c = m.revisions.marks.a?.m.find(([s, e]) => s <= i && i + w.length <= e)?.[2] ?? '';
        i += w.length + 1;
        return `${w}:${c}`;
      }).join(' ');
      if (got !== want) wrong.push(`${seed}: ${got} ≠ ${want}`);
    }
  }
  eq('random edits of two versions: every word has its colour', [wrong.slice(0, 2), n > 400], [[], true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
