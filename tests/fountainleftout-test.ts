// The Fountain export says what formatting it leaves out (#521), as the FDX export does: strikethrough and
// highlights (Fountain has no marks for them) and bold, italic and underline outside action, general text,
// dialogue and parentheticals – the only elements Fountain emphasis is written in (D-175: in a scene heading,
// a cue or a transition the marks would change what the element is). The text itself always goes in.
import { fountainLeftOut, parseFountain, toFountain } from '../src/fountain';
import { flatMarks, groupMarks, type Span } from '../src/textmarks';
import { emptyMeta, type Block } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const S = (s: number, e: number, k: Span['k']): Span => (k === 'highlight' ? { s, e, k, c: 'yellow' } : { s, e, k });
const marks = (blocks: Block[], m: Record<string, Span[]>) => flatMarks(new Map(Object.entries(m)), blocks);

const STRIKE = 'Přeškrtnutí se do Fountainu nepřenáší (Fountain ho nezná) – text se přenese bez něj, přeškrtnutí zůstává v projektu, v PDF a v exportu FDX.';
const HL = 'Zvýraznění barvou se do Fountainu nepřenáší (Fountain ho nezná) – zůstává v projektu a v exportu FDX.';
const emphasis = (where: string) => `Tučné, kurzíva a podtržení ${where} se do Fountainu nepřenášejí (Fountain je zapisuje jen v akci, obecném textu, replice a poznámce v závorce) – zůstávají v projektu, v PDF a v exportu FDX.`;

// ---- what is said
{
  const blocks = [B('h', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr vaří kávu.'), B('c', 'PETR', 'character'), B('p', '(tiše)', 'parenthetical'), B('d', 'Dobré ráno.', 'dialogue'), B('g', 'Obecně.', 'general'), B('t', 'STŘIH:', 'transition')];
  eq('L1 no formatting: nothing said', [fountainLeftOut(blocks), fountainLeftOut(blocks, [])], [null, null]);
  const written = marks(blocks, { a: [S(0, 4, 'bold')], p: [S(1, 5, 'italic')], d: [S(0, 5, 'underline')], g: [S(0, 6, 'bold')] });
  eq('L2 bold, italic and underline where Fountain writes them: nothing said', fountainLeftOut(blocks, written), null);
  eq('L3 strikethrough in action', fountainLeftOut(blocks, marks(blocks, { a: [S(5, 9, 'strike')] })), STRIKE);
  eq('L4 strikethrough in a scene heading too (one sentence)', fountainLeftOut(blocks, marks(blocks, { h: [S(0, 4, 'strike')], d: [S(0, 5, 'strike')] })), STRIKE);
  eq('L5 a highlight', fountainLeftOut(blocks, marks(blocks, { d: [S(0, 5, 'highlight')] })), HL);
  eq('L6 bold in a scene heading', fountainLeftOut(blocks, marks(blocks, { h: [S(4, 7, 'bold')] })), emphasis('v záhlaví scény'));
  eq('L7 in a heading, a cue and a transition (named once each, in order)', fountainLeftOut(blocks, marks(blocks, { t: [S(0, 3, 'underline')], h: [S(0, 3, 'bold'), S(4, 7, 'italic')], c: [S(0, 4, 'bold')] })), emphasis('v záhlaví scény, ve jménu postavy a v přechodu'));
  eq('L8 all of it: strikethrough, highlight, then the elements', fountainLeftOut(blocks, marks(blocks, { h: [S(0, 3, 'bold')], a: [S(0, 4, 'strike'), S(5, 9, 'highlight')] })), `${STRIKE} ${HL} ${emphasis('v záhlaví scény')}`);
  const other = [B('s', 'DETAIL', 'shot'), B('x', 'AKT DRUHÝ', 'act'), B('n', 'zkontrolovat', 'note')];
  eq('L9 a shot, an act and a working note', fountainLeftOut(other, marks(other, { s: [S(0, 2, 'bold')], x: [S(0, 3, 'italic')], n: [S(0, 3, 'underline')] })), emphasis('v záběru, v novém aktu a v pracovní poznámce'));
  // A footnote goes into Fountain as a note of its own (D-177): not formatting left out.
  eq('L10 a footnote in a scene heading: nothing said', fountainLeftOut(blocks, marks(blocks, { h: [{ s: 2, e: 3, k: 'footnote', n: { id: 'f', text: 'x' } }] })), null);
}

// ---- only what the export writes
{
  const blocks = [B('a', 'Akce.'), B('e', '   ', 'scene')];
  eq('W1 marks of an element not in the file (unknown id) are not counted', fountainLeftOut(blocks, [{ blockId: 'zz', start: 0, end: 3, kind: 'strike' }]), null);
  eq('W2 an empty element is skipped by the export: its marks not counted', fountainLeftOut(blocks, [{ blockId: 'e', start: 0, end: 2, kind: 'bold' }]), null);
  eq('W3 an empty mark is not counted', fountainLeftOut(blocks, [{ blockId: 'a', start: 2, end: 2, kind: 'strike' }]), null);
}

// ---- the export itself (D-175): what the notice says is what the file lacks
{
  const blocks = [B('h', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr vaří kávu.'), B('c', 'PETR', 'character'), B('d', 'Dobré ráno.', 'dialogue')];
  const tm = marks(blocks, { h: [S(5, 8, 'bold')], a: [S(0, 4, 'bold'), S(5, 9, 'strike')], d: [S(0, 5, 'italic')] });
  const out = toFountain(emptyMeta(), blocks, groupMarks(tm));
  const lines = out.split('\n');
  eq('X1 the scene heading without emphasis (D-175), the text whole', lines.includes('INT. DŮM - DEN'), true);
  eq('X2 bold and italic where written; the struck text plain', [lines.includes('**Petr** vaří kávu.'), lines.includes('*Dobré* ráno.')], [true, true]);
  const back = parseFountain(out);
  eq('X3 read back: the text whole, the heading and the struck words without formatting', [back.blocks.map((b) => b.text), (back.textMarks ?? []).map((m) => m.kind).sort()], [['INT. DŮM - DEN', 'Petr vaří kávu.', 'PETR', 'Dobré ráno.'], ['bold', 'italic']]);
  eq('X4 … and the export says so', fountainLeftOut(blocks, tm), `${STRIKE} ${emphasis('v záhlaví scény')}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
