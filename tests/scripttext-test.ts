// The screenplay as plain text (#335, D-162): indents and capitals as the editor lays out, the same pages
// as the PDF (paginate.ts, #298) with numbers and (MORE) / (CONT'D), a page range, the title page on its
// own switch, continuous text, scene numbers.
import { scriptText, type ScriptTextOptions } from '../src/scripttext';
import { paginate } from '../src/paginate';
import { emptyMeta, type Block } from '../src/types';
import { parsePageRange } from '../src/exportopts';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const opts = (o: Partial<ScriptTextOptions> = {}): ScriptTextOptions => ({ titlePage: false, sceneNumbers: false, paginated: true, range: null, ...o });
const short: Block[] = [
  { id: 's1', type: 'scene', text: 'int. kavárna - den' },
  { id: 'a1', type: 'action', text: 'Petr sedí u okna.' },
  { id: 'c1', type: 'character', text: 'Petr' },
  { id: 'p1', type: 'parenthetical', text: '(tiše)' },
  { id: 'd1', type: 'dialogue', text: 'Kde je Jana?' },
  { id: 't1', type: 'transition', text: 'střih na:' },
];
const labels = new Map([['s1', '1']]);
const input = (blocks: Block[], meta = emptyMeta()) => ({ meta, blocks, size: 'a4' as const, labels });

// ---- layout
{
  const text = scriptText(input(short), opts());
  const lines = text.split('\r\n');
  eq('CRLF line ends, one at the end', [text.endsWith('\r\n'), text.includes('\n') && !/[^\r]\n/.test(text)], [true, true]);
  eq('heading in capitals at the margin', lines[0], 'INT. KAVÁRNA - DEN');
  eq('a blank line between elements', lines[1], '');
  eq('action as written', lines[2], 'Petr sedí u okna.');
  eq('cue 22 characters in, capitals', lines[4], ' '.repeat(22) + 'PETR');
  eq('parenthetical 16 in, no blank line before', lines[5], ' '.repeat(16) + '(tiše)');
  eq('dialogue 10 in', lines[6], ' '.repeat(10) + 'Kde je Jana?');
  eq('transition right-aligned to 60 characters, capitals', lines[8], 'STŘIH NA:'.padStart(60));
  eq('no trailing spaces', lines.every((l) => l === l.trimEnd()), true);
  eq('page 1 has no number', text.includes('1.'), false);
  const long = 'slovo '.repeat(20).trim();
  const wrapped = scriptText(input([{ id: 'd', type: 'dialogue', text: long }]), opts()).split('\r\n').filter(Boolean);
  eq('dialogue wrapped at 35 characters', wrapped.every((l) => l.length - 10 <= 35) && wrapped.length > 1, true);
}

// ---- title page
{
  const meta = { ...emptyMeta(), title: 'Dům', author: 'Petr Novák', draftDate: '22. 12. 2026' };
  const without = scriptText(input(short, meta), opts());
  const withTp = scriptText(input(short, meta), opts({ titlePage: true }));
  eq('title page only when switched on', [without.includes('DŮM'), withTp.includes('DŮM'), withTp.includes('Petr Novák')], [false, true, true]);
  eq('title centred', withTp.split('\r\n').find((l) => l.includes('DŮM')), ' '.repeat(28) + 'DŮM');
  eq('title page first, the script after it', withTp.indexOf('DŮM') < withTp.indexOf('INT. KAVÁRNA'), true);
  // D-162 Q2: the title page follows its switch alone, a page range never drops it.
  const r = (parsePageRange('2-') as { ok: true; range: { from: number; to: number }[] }).range;
  eq('title page also with a range', scriptText(input(short, meta), opts({ titlePage: true, range: r })).includes('DŮM'), true);
}

// ---- pages: the same as the PDF, (MORE) / (CONT'D), numbers, range
{
  // As many actions before a long speech as it takes to break the speech across pages 1 and 2.
  const make = (n: number) => {
    const bs: Block[] = [{ id: 's1', type: 'scene', text: 'INT. A - DEN' }];
    for (let i = 0; i < n; i++) bs.push({ id: `a${i}`, type: 'action', text: `Akce číslo ${i}. Něco se děje.` });
    bs.push({ id: 'c', type: 'character', text: 'Jana' });
    bs.push({ id: 'd', type: 'dialogue', text: Array.from({ length: 30 }, (_, i) => `Věta ${i} je tady.`).join(' ') });
    for (let i = 0; i < 60; i++) bs.push({ id: `b${i}`, type: 'action', text: `Další akce ${i}.` });
    return bs;
  };
  let n = 10;
  while (n < 40 && ![...paginate(make(n), 'a4').splits.values()].flat().some((s) => s.more)) n++;
  const blocks = make(n);
  const pag = paginate(blocks, 'a4');
  const text = scriptText(input(blocks), opts());
  const numbers = [...text.matchAll(/^ +(\d+)\.$/gm)].map((m) => Number(m[1]));
  eq('page numbers 2…N as the pagination', numbers, Array.from({ length: pag.pageCount - 1 }, (_, i) => i + 2));
  eq('page number at the right edge', text.split('\r\n').find((l) => l.trim() === '2.'), '2.'.padStart(60));
  const split = [...pag.splits.values()].flat().some((s) => s.more);
  eq('a broken speech: (MORE) and JANA (CONT\'D)', split ? [text.includes(' '.repeat(22) + '(MORE)'), text.includes(' '.repeat(22) + "JANA (CONT'D)")] : 'no split', [true, true]);
  // (MORE) is the last line of its page – right before the next page's number.
  const lines = text.split('\r\n');
  const moreAt = lines.findIndex((l) => l.trim() === '(MORE)');
  const nextNumber = lines.findIndex((l, k) => k > moreAt && /^ +\d+\.$/.test(l));
  eq('(MORE) at the bottom of the page the speech breaks on', moreAt >= 0 && lines.slice(moreAt + 1, nextNumber).every((l) => l === '') && lines[nextNumber].trim() === `${pag.splits.get(blocks.findIndex((b) => b.id === 'd'))![0].page}.`, true);
  eq('the cue (CONT\'D) right after the page number', lines[nextNumber + 2], ' '.repeat(22) + "JANA (CONT'D)");
  const r = (parsePageRange('2') as { ok: true; range: { from: number; to: number }[] }).range;
  const only2 = scriptText(input(blocks), opts({ range: r }));
  eq('a range: only page 2', [[...only2.matchAll(/^ +(\d+)\.$/gm)].map((m) => m[1]), only2.includes('INT. A - DEN')], [['2'], false]);
  const firstOn2 = blocks.findIndex((_, i) => pag.blockPage[i] === 2 && !pag.splits.has(i));
  eq('page 2 holds its own blocks', firstOn2 > 0 && only2.includes(blocks[firstOn2].text), true);
  const cont = scriptText(input(blocks), opts({ paginated: false }));
  eq('continuous text: no page numbers, no (MORE)', [/^ +\d+\.$/m.test(cont), cont.includes('(MORE)'), cont.includes("(CONT'D)")], [false, false, false]);
  eq('continuous text keeps every element', cont.includes('Další akce 59.') && cont.includes('Akce číslo 0.'), true);
  // The paper of the export changes the pages (D-162 Q1), not the project.
  const letter = scriptText({ ...input(blocks), size: 'letter' }, opts());
  eq('letter paper: the pages of letter', [...letter.matchAll(/^ +(\d+)\.$/gm)].length, paginate(blocks, 'letter').pageCount - 1);
}

// ---- scene numbers
{
  const text = scriptText(input(short), opts({ sceneNumbers: true }));
  const lines = text.split('\r\n');
  eq('scene number in the left gutter and after the heading', lines[0], '1     ' + 'INT. KAVÁRNA - DEN'.padEnd(60) + '  1');
  eq('the other lines shifted by the gutter', lines[4], ' '.repeat(6 + 22) + 'PETR');
}


// ---- the element types of #297: shot in capitals, a new act centred on a page of its own
{
  const blocks: Block[] = [
    { id: 's1', type: 'scene', text: 'INT. A - DEN' },
    { id: 'g', type: 'general', text: 'Obecný text.' },
    { id: 'sh', type: 'shot', text: 'detail ruky' },
    { id: 'act', type: 'act', text: 'druhé dějství' },
    { id: 'a', type: 'action', text: 'Akce.' },
  ];
  const text = scriptText(input(blocks), opts());
  const lines = text.split('\r\n');
  eq('shot in capitals at the margin, general as written', [lines.includes('DETAIL RUKY'), lines.includes('Obecný text.')], [true, true]);
  const act = lines.find((l) => l.includes('DRUHÉ DĚJSTVÍ'));
  eq('a new act centred in capitals', act, ' '.repeat(Math.floor((60 - 'DRUHÉ DĚJSTVÍ'.length) / 2)) + 'DRUHÉ DĚJSTVÍ');
  const pag = paginate(blocks, 'a4');
  const pageOf = (needle: string) => {
    let page = 1;
    for (const l of lines) {
      const m = /^ +(\d+)\.$/.exec(l);
      if (m) page = Number(m[1]);
      if (l.includes(needle)) return page;
    }
    return 0;
  };
  eq('the act on the page the pagination gives it', [pageOf('DRUHÉ DĚJSTVÍ'), pageOf('Akce.')], [pag.blockPage[3], pag.blockPage[4]]);
}


// ---- working notes (#341, D-165): never in the text, the pages as without them
{
  const withNotes: Block[] = [...short.slice(0, 2), { id: 'n1', type: 'note', text: 'Pracovní poznámka: přepsat' }, ...short.slice(2, 4), { id: 'n2', type: 'note', text: 'Druhá poznámka' }, ...short.slice(4)];
  eq('working notes left out, the rest as without them', scriptText(input(withNotes), opts()), scriptText(input(short), opts()));
  eq('continuous text without notes too', scriptText(input(withNotes), opts({ paginated: false })).includes('poznámka'), false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
