// Formátování textu (#353, D-175) in and out of other formats: Fountain emphasis (never losing text), Final
// Draft runs, the clipboard's HTML – written for other apps, read only through the safe reader (Q3: malicious
// input never runs, loads or lands in the page) – and the formatting of another reading put onto the elements.
// Import and export of whole scripts with dual dialogue (#350) keep the formatting of both columns.
import { blockedRequests } from './dom-setup';
import { cpuMs } from './cputime';
import { rndFrom, tally } from './rnd';
const { alignRuns, fdxColor, fdxFormat, fdxRunAttrs, htmlRuns, HTML_LIMITS, parseEmphasis, toHtml, writeEmphasis } = await import('../src/markcodec');
const { parseFountain, toFountain } = await import('../src/fountain');
const { parseFdx, toFdx } = await import('../src/fdx');
const { groupMarks, tidy, toRuns } = await import('../src/textmarks');
const { newProject } = await import('../src/types');
const { parseImport } = await import('../src/scriptimport');
import type { Span, TextMark } from '../src/textmarks';
import type { Block } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const b = (s: number, e: number): Span => ({ s, e, k: 'bold' });
const it = (s: number, e: number): Span => ({ s, e, k: 'italic' });
const un = (s: number, e: number): Span => ({ s, e, k: 'underline' });
const st = (s: number, e: number): Span => ({ s, e, k: 'strike' });
const hl = (s: number, e: number, c: import('../src/textmarks').HlColor = 'yellow'): Span => ({ s, e, k: 'highlight', c });

// ---- Fountain: reading
{
  eq('F1 *italic*', parseEmphasis('Ten *velký* pes'), { text: 'Ten velký pes', spans: [it(4, 9)] });
  eq('F2 **bold**', parseEmphasis('**tučné**'), { text: 'tučné', spans: [b(0, 5)] });
  eq('F3 ***both***', parseEmphasis('***obojí***'), { text: 'obojí', spans: [b(0, 5), it(0, 5)] });
  eq('F4 _underline_', parseEmphasis('_podtržení_ text'), { text: 'podtržení text', spans: [un(0, 9)] });
  eq('F5 an underscore inside a word is a character', parseEmphasis('soubor file_name_x'), { text: 'soubor file_name_x', spans: [] });
  eq('F6 \\* and \\_ are the characters', parseEmphasis('\\*hvězda\\* a \\_čára\\_'), { text: '*hvězda* a _čára_', spans: [] });
  eq('F7 a star with spaces around is no emphasis', parseEmphasis('2 * 3 * 4'), { text: '2 * 3 * 4', spans: [] });
  eq('F8 per line', parseEmphasis('a *b*\n*c* d'), { text: 'a b\nc d', spans: [it(2, 3), it(4, 5)] });
  eq('F9 nested', parseEmphasis('**tučně *obojí* tučně**'), { text: 'tučně obojí tučně', spans: [b(0, 17), it(6, 11)] });
  eq('F10 an unclosed marker stays text', parseEmphasis('*jen začátek'), { text: '*jen začátek', spans: [] });
}

// ---- Fountain: writing – read back the same, never losing text
{
  eq('W1 italic', writeEmphasis('Ten velký pes', [it(4, 9)]), 'Ten *velký* pes');
  eq('W2 bold and italic over the same text', writeEmphasis('obojí', [b(0, 5), it(0, 5)]), '***obojí***');
  eq('W3 spaces at the ends of a span stay outside', writeEmphasis('a b c', [b(1, 4)]), 'a **b** c');
  eq('W4 strikethrough and highlights have no Fountain form', writeEmphasis('abc', [st(0, 3), hl(0, 3)]), 'abc');
  eq('W5 literal stars that would read as emphasis are escaped', writeEmphasis('2*3*4', []), '2\\*3\\*4');
  eq('W6 … and read back as the characters', parseEmphasis(writeEmphasis('2*3*4', [])), { text: '2*3*4', spans: [] });
  eq('W7 nested kinds read back', parseEmphasis(writeEmphasis('abcdef', [b(0, 6), it(2, 4)])), { text: 'abcdef', spans: [b(0, 6), it(2, 4)] });
  // Crossing kinds can't be said in Fountain without being read otherwise: the text stays, the emphasis goes.
  eq('W7b crossing kinds: the text exactly, no emphasis rather than a wrong one', parseEmphasis(writeEmphasis('abcdef', [b(0, 4), it(2, 6)])).text, 'abcdef');
  // Property: any text with any spans – the text always comes back exactly.
  const rnd = rndFrom(7);
  const letters = tally(8);
  const formats = tally(3);
  const alphabet = ['a', 'b', ' ', '*', '_', '\\', 'ř', '\n'];
  let lost = 0;
  let wrong = 0;
  let example = '';
  for (let n = 0; n < 1500; n++) {
    const len = 1 + rnd(14);
    let t = '';
    for (let i = 0; i < len; i++) t += alphabet[letters.add(rnd(alphabet.length))];
    const spans: Span[] = [];
    for (let i = rnd(3); i > 0; i--) {
      const s = rnd(len);
      const e = s + 1 + rnd(len - s);
      spans.push({ s, e, k: (['bold', 'italic', 'underline'] as const)[formats.add(rnd(3))] });
    }
    const w = writeEmphasis(t, spans);
    const back = parseEmphasis(w);
    if (back.text !== t) lost++;
    // What comes back is never formatting that wasn't there (adjacent spans of a kind are one).
    const had = tidy(spans, t.length);
    for (const m of back.spans)
      if (!had.some((x) => x.k === m.k && x.s <= m.s && m.e <= x.e)) {
        wrong++;
        example ||= JSON.stringify({ t, spans, w, back: back.spans });
      }
  }
  eq('W8 1 500 random texts: the text always comes back', lost, 0);
  eq('W9 … and never with formatting it didn’t have', [wrong, example], [0, '']);
  eq('W10 … and the texts really differ: every letter, every kind (#715)', [letters.even(), formats.even()], [true, true]);
}

// ---- Final Draft runs
{
  eq('X1 a 16-bit colour to the nearest of the palette', [fdxColor('#FFFFE0E06666'), fdxColor('#A6E3A1'), fdxColor('#FFFFFFFFFFFF'), fdxColor('rgb(1,2,3)'), fdxColor(undefined)], ['yellow', 'green', undefined, undefined, undefined]);
  eq('X2 Style and Background', fdxFormat({ Style: 'Bold+Italic+Underline+Strikeout', Background: '#FFFFE0E06666' }), { bold: true, italic: true, underline: true, strike: true, highlight: 'yellow' });
  eq('X3 AllCaps and others are no formatting', fdxFormat({ Style: 'AllCaps' }), {});
  eq('X4 written attributes', fdxRunAttrs({ bold: true, strike: true, highlight: 'yellow' }), ' Style="Bold+Strikeout" Background="#FFFFE0E06666"');
  eq('X5 plain run: no attributes', fdxRunAttrs({}), '');
}

// ---- whole scripts, with dual dialogue (#350): export and import keep the formatting by element
{
  const meta = newProject().meta;
  const blocks: Block[] = [
    { id: 'h', type: 'scene', text: 'INT. KUCHYNĚ - DEN' },
    { id: 'a', type: 'action', text: 'Petr vaří kávu. Jana čte.' },
    { id: 'c1', type: 'character', text: 'PETR' },
    { id: 'p1', type: 'parenthetical', text: '(tiše)' },
    { id: 'd1', type: 'dialogue', text: 'Dobré ráno.' },
    { id: 'c2', type: 'character', text: 'JANA', dual: 1 },
    { id: 'd2', type: 'dialogue', text: 'Ahoj, Petře.' },
  ];
  const marks: TextMark[] = [
    { blockId: 'a', start: 0, end: 4, kind: 'bold' },
    { blockId: 'a', start: 16, end: 20, kind: 'italic' },
    { blockId: 'a', start: 5, end: 9, kind: 'highlight', color: 'green' },
    { blockId: 'p1', start: 1, end: 5, kind: 'italic' },
    { blockId: 'd1', start: 0, end: 5, kind: 'underline' },
    { blockId: 'd1', start: 6, end: 10, kind: 'strike' },
    { blockId: 'd2', start: 6, end: 11, kind: 'bold' },
  ];
  const by = groupMarks(marks);
  /** The marks by the element's place (imports make new ids). */
  const byPlace = (bs: Block[], ms: TextMark[] | undefined) => {
    const g = groupMarks(ms);
    return bs.map((x) => `${x.type}${x.dual ? '^' : ''}:${x.text}:${JSON.stringify(g.get(x.id) ?? [])}`);
  };

  const fdx = parseFdx(toFdx(meta, blocks, undefined, by));
  eq('I1 FDX: every kind and colour comes back, both columns of the dual dialogue too', byPlace(fdx.blocks, fdx.textMarks), byPlace(blocks, marks));
  const plain = toFdx(meta, blocks);
  eq('I2 FDX without formatting: exactly as before (one plain run per paragraph)', [plain.includes('<Text>Petr vaří kávu. Jana čte.</Text>'), /<Text (Style|Background)=/.test(plain)], [true, false]);

  const fountain = toFountain(meta, blocks, by);
  eq('I3 Fountain: bold, italic, underline in action, dialogue and inside the brackets', ['**Petr** vaří kávu. *Jana* čte.', '(*tiše*)', '_Dobré_ ráno.', 'Ahoj, **Petře**.', 'JANA ^'].map((l) => fountain.split('\n').includes(l)), [true, true, true, true, true]);
  const fp = parseFountain(fountain);
  // Fountain has no strikethrough or highlight: those are left out, the rest comes back.
  const fountainable = marks.filter((m) => m.kind !== 'strike' && m.kind !== 'highlight');
  eq('I4 Fountain read back: the same text and the formatting Fountain can say', byPlace(fp.blocks, fp.textMarks), byPlace(blocks, fountainable));
  eq('I5 Fountain without formatting: no emphasis written', toFountain(meta, blocks).includes('*'), false);
  const cue = parseFountain('INT. DŮM - DEN\n\n*Petr* vchází.\n\nPETR\n**Ahoj.**\n');
  // Literal asterisks and underscores in elements without formatting are never lost (G4).
  const lit: Block[] = [
    { id: 's', type: 'scene', text: 'INT. *TAJNÝ* SKLEP - NOC' },
    { id: 'x', type: 'action', text: 'Nápis *VSTUP ZAKÁZÁN* a soubor moje_data_2.txt v C:\\_temp.' },
    { id: 'c', type: 'character', text: 'PETR' },
    { id: 'q', type: 'parenthetical', text: '(*šeptá*)' },
    { id: 'd', type: 'dialogue', text: 'Řekl _nikdy_ a **dost**.' },
  ];
  const back = parseFountain(toFountain(meta, lit));
  eq('I5b literal * and _ without formatting: the same text back, no formatting made up', byPlace(back.blocks, back.textMarks), byPlace(lit, []));
  // Import (D-175): only a Fountain file reads emphasis; plain text keeps its asterisks as text.
  const src = 'INT. DŮM - DEN\n\nNápis *VSTUP* na dveřích.\n';
  const enc = (t: string) => new TextEncoder().encode(t);
  const imp = await Promise.all(['s.fountain', 's.txt'].map((name) => parseImport({ name, bytes: enc(src) }, 'fountain')));
  eq('I5c import: Fountain formats, .txt keeps the text', imp.map((r) => [r.blocks[1]?.text, !!(r as { textMarks?: unknown[] }).textMarks?.length]), [['Nápis VSTUP na dveřích.', true], ['Nápis *VSTUP* na dveřích.', false]]);
  eq('I6 Fountain import: emphasis out of the text into formatting', byPlace(cue.blocks, cue.textMarks), ['scene:INT. DŮM - DEN:[]', `action:Petr vchází.:${JSON.stringify([it(0, 4)])}`, 'character:PETR:[]', `dialogue:Ahoj.:${JSON.stringify([b(0, 5)])}`]);
}

// ---- HTML on the clipboard: written for other apps, read back here
{
  eq('H1 written', toHtml([{ text: 'a b', spans: [b(0, 1)] }, { text: '', spans: [] }]), '<meta charset="utf-8"><meta name="aidraft-marks" content="1"><p><b>a</b> b</p><p><br></p>');
  const html = toHtml([{ text: 'Petr <vaří> & čte', spans: [b(0, 4), un(5, 11), hl(14, 17, 'green')] }]);
  eq('H2 escaped text', [html.includes('&lt;vaří&gt;'), html.includes(' &amp; ')], [true, true]);
  eq('H3 read back onto the same text', alignRuns(htmlRuns(html)!, ['Petr <vaří> & čte']), [[b(0, 4), un(5, 11), hl(14, 17, 'green')]]);
  // Google Docs wraps everything in <b style="font-weight:normal">.
  const docs = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><span style="font-weight:700">Tučné</span><span style="font-weight:400"> a </span><span style="font-style:italic;text-decoration:underline line-through">kurzíva</span></b>';
  eq('H4 Google Docs: only what its spans say', alignRuns(htmlRuns(docs)!, ['Tučné a kurzíva']), [[b(0, 5), it(8, 15), un(8, 15), st(8, 15)]]);
  eq('H5 Word: <strong>, <em>, <u>, <del>', alignRuns(htmlRuns('<p><strong>a</strong><em>b</em><u>c</u><del>d</del></p>')!, ['abcd']), [[b(0, 1), it(1, 2), un(2, 3), st(3, 4)]]);
  eq('H6 a colour from elsewhere is no highlight (only bold, italic, underline, strikethrough – Q3)', htmlRuns('<span style="background-color:yellow">x</span><mark>y</mark><mark data-hl="red">z</mark>'), null);
  eq('H7 this app’s own highlight is kept', alignRuns(htmlRuns(toHtml([{ text: 'zelená', spans: [hl(0, 6, 'green')] }]))!, ['zelená']), [[hl(0, 6, 'green')]]);
  eq('H7b the same mark from another app or page is no highlight (Q3)', htmlRuns('<mark data-hl="green">zelená</mark>'), null);
  eq('H7c an unknown colour is never written', /data-hl|background|mso-highlight/.test(toHtml([{ text: 'x', spans: [{ s: 0, e: 1, k: 'highlight', c: 'red' as 'yellow' }] }])), false);
  // #540: Word takes a highlight from a span with `background` and `mso-highlight` (as Word writes it), never from <mark>.
  const one = (c: 'yellow' | 'green' | 'blue' | 'pink' | 'orange' | 'violet') => toHtml([{ text: 'x', spans: [hl(0, 1, c)] }]).replace(/^.*<p>|<\/p>$/g, '');
  eq('H7d #540 the highlight for Word: a span with background and mso-highlight', [one('yellow'), one('green'), one('blue'), one('pink')], [
    '<span data-hl="yellow" style="background:#ffe066;mso-highlight:yellow">x</span>',
    '<span data-hl="green" style="background:#a6e3a1;mso-highlight:lime">x</span>',
    '<span data-hl="blue" style="background:#a5d8ff;mso-highlight:aqua">x</span>',
    '<span data-hl="pink" style="background:#fcc2d7;mso-highlight:fuchsia">x</span>',
  ]);
  eq('H7e #540 orange and violet (no light Word highlight): the exact colour as the background only', [one('orange'), one('violet')], ['<span data-hl="orange" style="background:#ffc078">x</span>', '<span data-hl="violet" style="background:#d0bfff">x</span>']);
  eq('H7f #540 no <mark> written any more', toHtml([{ text: 'x', spans: [hl(0, 1, 'green')] }]).includes('<mark'), false);
  eq('H7g #540 every colour and the other marks read back here (another window too)', (['yellow', 'green', 'blue', 'pink', 'orange', 'violet'] as const).map((c) => tidy(alignRuns(htmlRuns(toHtml([{ text: 'ab', spans: [hl(0, 2, c), b(0, 1)] }]))!, ['ab'])[0], 2)), (['yellow', 'green', 'blue', 'pink', 'orange', 'violet'] as const).map((c) => tidy([hl(0, 2, c), b(0, 1)], 2)));
  eq('H7h #540 the <mark> of an earlier version (another window still open) is read as before', alignRuns(htmlRuns('<meta name="aidraft-marks" content="1"><p><mark data-hl="green" style="background-color:#a6e3a1">zelená</mark></p>')!, ['zelená']), [[hl(0, 6, 'green')]]);
  eq('H7i #540 a span with data-hl from another app or page is no highlight (Q3)', htmlRuns('<span data-hl="green" style="background:#a6e3a1;mso-highlight:lime">zelená</span>'), null);
  eq('H8 nothing formatted = null (the plain text is pasted as before)', htmlRuns('<p>jen text</p>'), null);
}

// ---- HTML on the clipboard: malicious input (Q3) – nothing runs, loads or gets into the page
{
  const g = globalThis as unknown as Record<string, unknown>;
  const before = document.body.innerHTML;
  const requests = blockedRequests.length;
  const evil =
    '<script>globalThis.__fmtPwned = 1</script>' +
    '<img src="http://evil.example/x.png" onerror="globalThis.__fmtPwned = 2">' +
    '<svg onload="globalThis.__fmtPwned = 3"><b>v svg</b></svg>' +
    '<iframe src="http://evil.example/"></iframe>' +
    '<link rel="stylesheet" href="http://evil.example/x.css"><style>body{display:none}</style>' +
    '<a href="javascript:globalThis.__fmtPwned = 4"><b>klik</b></a>' +
    '<b onmouseover="globalThis.__fmtPwned = 5" style="font-weight:bold;background:url(http://evil.example/bg.png)">tučně</b>' +
    '<template><b>skryté</b></template><textarea><b>ne</b></textarea>';
  const runs = htmlRuns(evil);
  eq('M1 only text and bold come out – no script, image, svg, frame, style, template or form text', runs, [{ t: 'kliktučně', f: { bold: true } }]);
  await new Promise((r) => setTimeout(r, 20));
  eq('M2 nothing ran', g.__fmtPwned, undefined);
  eq('M3 nothing was requested (images, frames, styles, links)', blockedRequests.length, requests);
  eq('M4 nothing of it got into the page', document.body.innerHTML, before);
  eq('M5 too large: not read at all', htmlRuns(`<b>${'x'.repeat(HTML_LIMITS.chars)}</b>`), null);
  eq('M6 too deep: not read', htmlRuns('<span>'.repeat(HTML_LIMITS.depth + 5) + '<b>x</b>'), null);
  eq('M7 too many nodes: not read', htmlRuns('<i>a</i>'.repeat(HTML_LIMITS.nodes / 2 + 10)), null);
  eq('M8 a huge style attribute is cut, never a problem', alignRuns(htmlRuns(`<span style="${'color:red;'.repeat(50_000)}font-weight:700">x</span><b>y</b>`)!, ['xy']), [[b(1, 2)]]);
  eq('M9 not HTML at all', [htmlRuns(''), htmlRuns('\u0000\u0001<<<>>>')], [null, null]);
  const t0 = cpuMs();
  eq('M10 far too many tags: not even parsed', htmlRuns('<b>'.repeat(HTML_LIMITS.nodes * 2 + 1) + 'x'), null);
  eq('M10b … and that is quick', cpuMs() - t0 < 1000, true);
}

// ---- a footnote on an emoji (#614): copied and pasted with the emoji whole
{
  const html = toHtml([{ text: 'a😀b', spans: [{ s: 2, e: 3, k: 'footnote', n: { id: 'n1', text: 'Pozn' } }] }]);
  const back = htmlRuns(html)!;
  eq('E1 the emoji is whole in the HTML and after reading it', [html.includes('>😀</span>'), alignRuns(back, ['a😀b'])[0]], [true, [{ s: 2, e: 3, k: 'footnote', n: { id: 'n1', text: 'Pozn' } }]]);
}

// ---- Nothing polynomial on long lines (G4): Fountain emphasis and runs of alternating formatting
{
  // Each italic match used to search the whole rest again for an underline that never comes.
  const line = '*x* '.repeat(1250) + '_a '.repeat(1666);
  let t0 = cpuMs();
  const r = parseEmphasis(line);
  eq('Q1 a long line of many marks and an unclosed kind: read', [r.spans.length, r.text.length], [1250, line.length - 2500]);
  eq('Q1b … quickly', cpuMs() - t0 < 1500, true);
  const runs = Array.from({ length: 50_000 }, (_, i) => ({ t: 'ab', f: i % 2 ? { highlight: 'green' as const } : { highlight: 'yellow' as const, bold: true as const } }));
  t0 = cpuMs();
  const spans = tidy(alignRuns(runs, ['ab'.repeat(50_000)])[0], 100_000);
  eq('Q2 100 000 characters of alternating highlights and bold: all kept', spans.length, 75_000);
  eq('Q2b … quickly', cpuMs() - t0 < 3000, true);
}

// ---- alignRuns: formatting of another reading onto the texts made from it
{
  const src = toRuns('INT. DŮM - DEN\nPetr vchází.\n\nPETR\nAhoj.', [b(15, 19), it(34, 39)]);
  eq('L1 element by element, spaces and blank lines between them skipped', alignRuns(src, ['INT. DŮM - DEN', 'Petr vchází.', 'PETR', 'Ahoj.']), [[], [b(0, 4)], [], [it(0, 5)]]);
  eq('L2 letter case may differ (a heading in capitals)', alignRuns(toRuns('int. dům', [b(0, 3)]), ['INT. DŮM']), [[b(0, 3)]]);
  eq('L3 a text not in the source keeps no formatting, the next ones are still found', alignRuns(toRuns('Titulní strana\nPetr.', [b(15, 19)]), ['Úplně jiný', 'Petr.']), [[], [b(0, 4)]]);
  eq('L4 an empty text: none', alignRuns(src, ['']), [[]]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
