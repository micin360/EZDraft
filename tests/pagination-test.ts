// Industry-standard pagination (#298): (MORE) / (CONT'D) across pages, action broken between sentences,
// „only at the end of a sentence“ / „anywhere“, the Standard 60 / Modern 61 width presets, the rules of a
// project (validation) and the speed of a long script.
import {
  blockLines,
  contdCue,
  CONTD_TEXT,
  findSplit,
  lineStarts,
  MORE_TEXT,
  paginate,
  paginateLines,
  pageRules,
  sentenceStarts,
  STANDARD_RULES,
  textLines,
} from '../src/paginate';
import { cleanPageLayout, type Block, type ElementType } from '../src/types';
import { sceneEighths } from '../src/schedule';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let n = 0;
const B = (type: ElementType, text: string): Block => ({ id: `b${n++}`, type, text });
/** `k` one-line actions: 1 + 2 (k − 1) lines on a page. */
const fill = (k: number) => Array.from({ length: k }, () => B('action', 'x'));

// ---- the line model (the same wrap as before #298)
{
  const old = (p: string, width: number): number => {
    if (!p.length) return 1;
    let lines = 1;
    let cur = 0;
    for (let w of p.split(' ')) {
      const need = cur === 0 ? w.length : cur + 1 + w.length;
      if (need <= width) {
        cur = need;
        continue;
      }
      if (cur > 0) lines++;
      while (w.length > width) {
        w = w.slice(width);
        lines++;
      }
      cur = w.length;
    }
    return lines;
  };
  const samples = ['', 'a', 'x'.repeat(60), 'x'.repeat(61), 'x'.repeat(130), 'word '.repeat(40), 'a  b   c', 'aa\nbb\n\ncc', 'x'.repeat(59) + ' y', ' lead', 'trail '];
  let same = true;
  for (const s of samples) for (const w of [35, 38, 60, 61]) if (textLines(s, w) !== s.split('\n').reduce((a, p) => a + old(p, w), 0)) same = false;
  eq('line counts match the previous model', same, true);
  eq('line starts: wrapped words and a cut long word', lineStarts('aaaa bbbb cccc ' + 'z'.repeat(12), 9), [0, 10, 15, 24]);
  eq('line starts after a soft line break', lineStarts('ab\ncd', 10), [0, 3]);
  eq('Modern 61: a 61-character action is one line', blockLines({ id: 'x', type: 'action', text: 'x'.repeat(61) }, { width: 61, anywhere: false }), 1);
  eq('Standard 60: the same action takes two', blockLines({ id: 'x', type: 'action', text: 'x'.repeat(61) }), 2);
  eq('the width preset leaves dialogue alone', blockLines({ id: 'x', type: 'dialogue', text: 'x'.repeat(36) }, { width: 61, anywhere: false }), 2);
}

// ---- sentences
{
  eq('sentence starts', sentenceStarts('One. Two! Three? „Four.“ Five… six'), [5, 10, 17, 25]);
  eq('lower case after the terminator: the same sentence', sentenceStarts('Já… nevím. "Hello." he said. Ok'), [11, 29]);
  eq('no end after a number, an initial or an abbreviation', sentenceStarts('Přišel 5. května. Viděl J. Nováka, např. Petra, Dr. Smith. Konec'), [18, 59]);
  eq('a sentence may start with a digit, a quote or a dash', sentenceStarts('Jedna. 2 lidé. „Tři.“ – Čtyři.'), [7, 15, 22]);
  eq('a soft line break is a place to break', sentenceStarts('Line one\nline two'), [9]);
  eq('no break before the first character or at the end', sentenceStarts('End.'), []);
  const text = 'Aaaa aaaa aaaa. Bbbb bbbb bbbb. Cccc cccc cccc. Dddd dddd dddd.';
  // 15 characters a line: every sentence is one line.
  eq('split at a sentence: never fewer than 2 lines on the next page', findSplit(text, 0, 15, 3, false), { at: 32, lines: 2 });
  eq('… with more room too', findSplit(text, 0, 15, 10, false), { at: 32, lines: 2 });
  eq('one line of room: no split', findSplit(text, 0, 15, 1, false), null);
  eq('the only sentence end leaves 1 line on this page: no split', findSplit('Jedna. Word ' + 'word '.repeat(40) + 'end.', 0, 60, 3, false), null);
  // A blank line between paragraphs before the break stays on this page (the editor and the PDF show it).
  eq('a blank line before the break counts', findSplit('Jedna.\n\nDvě.\nTři.\nČtyři.', 0, 60, 2, false), { at: 8, lines: 2 });
  const long = 'word '.repeat(60).trim(); // one sentence, 5 lines of 60
  eq('no sentence end: no split at sentences', findSplit(long, 0, 60, 4, false), null);
  eq('anywhere: split between lines', findSplit(long, 0, 60, 4, true)?.lines, 3);
}

// ---- action across a page
{
  n = 0;
  const sentence = 'The rain hits the window hard and the house shakes in the wind. ';
  const action = B('action', sentence.repeat(8).trim()); // 8 sentences of 64 chars = 8+ lines
  const blocks = [...fill(25), action]; // 49 lines used; with the blank line 4 left
  const p = paginate(blocks, 'letter');
  const sp = p.splits.get(25);
  eq('a long action breaks instead of moving whole', !!sp && !p.breaks.has(25), true);
  eq('it breaks at the start of a sentence', sp && sentence.length * Math.round(sp[0].offset / sentence.length) === sp[0].offset, true);
  eq('the rest is on page 2, the action starts on page 1', [sp?.[0].page, p.blockPage[25]], [2, 1]);
  eq('no (MORE) on action', sp?.[0].more, undefined);
  const lines = textLines(action.text.slice(0, sp![0].offset).trimEnd(), 60);
  eq('pad = lines left unused', sp?.[0].pad, 54 - 49 - 1 - lines);
  eq('2 lines of room: still breaks (2 + rest)', paginate([...fill(26), action], 'letter').splits.has(26), true);
  eq('1 line of room: the action moves whole', paginate([...fill(26), B('action', 'x'), action], 'letter').breaks.has(27), true);
}

// ---- only at the end of a sentence vs. anywhere
{
  n = 0;
  const one = B('action', 'word '.repeat(70).trim()); // one sentence, 6 lines
  const blocks = [...fill(25), one];
  eq('one sentence: moves whole (only at the end of a sentence)', paginate(blocks, 'letter').breaks.has(25), true);
  const any = paginate(blocks, 'letter', undefined, { width: 60, anywhere: true });
  eq('anywhere: breaks between lines', [any.breaks.has(25), any.splits.get(25)?.[0].page], [false, 2]);
  const huge = B('action', 'word '.repeat(700).trim()); // one sentence of ~59 lines: taller than a page
  const hp = paginate([huge], 'letter');
  eq('a paragraph taller than a page breaks between lines even at sentences only', hp.splits.get(0)?.length, 1);
  eq('… and fills the first page', 54 - (hp.splits.get(0)?.[0].pad ?? -1), 54);
}

// ---- dialogue: (MORE) / (CONT'D)
{
  n = 0;
  const s = 'I told you a hundred times already. ';
  const speech = [B('character', 'Petr (V.O.)'), B('dialogue', s.repeat(12).trim())]; // 36 chars a line: 12 lines
  const blocks = [...fill(20), ...speech]; // 39 used; 54 − 39 − 1 (blank) − 1 (cue) − 1 (MORE) = 12 room
  const p = paginate(blocks, 'letter');
  eq('a speech that fits stays together', p.splits.size, 0);
  const tight = [...fill(23), ...speech]; // 45 used: room 54 − 45 − 1 − 1 − 1 = 6
  const q = paginate(tight, 'letter');
  const sp = q.splits.get(24)?.[0];
  eq('a long speech breaks inside the dialogue', [q.breaks.has(23), !!sp], [false, true]);
  eq('(MORE) and the cue repeated with (CONT\'D)', [sp?.more, sp?.contd], [true, `Petr (V.O.) ${CONTD_TEXT}`]);
  eq('6 lines of dialogue on page 1 (at a sentence)', textLines(speech[1].text.slice(0, sp!.offset).trimEnd(), 35), 6);
  eq('nothing left unused but (MORE)', sp?.pad, 0);
  eq('cue and dialogue start on page 1', [q.blockPage[23], q.blockPage[24]], [1, 1]);
  eq('the words', [MORE_TEXT, CONTD_TEXT], ['(MORE)', "(CONT'D)"]);
  eq('a cue that says it continues gets no second (CONT\'D)', [contdCue("JANA (CONT'D)"), contdCue('jana  (cont’d)'), contdCue(' Jana '), contdCue('PETR (CONT.)'), contdCue('PETR (continued)'), contdCue('PETR (POKRAČ.)')], ["JANA (CONT'D)", 'jana (cont’d)', "Jana (CONT'D)", 'PETR (CONT.)', 'PETR (continued)', 'PETR (POKRAČ.)']);
  eq('… and one with an extension gets it after it', contdCue('PETR (V.O.)'), "PETR (V.O.) (CONT'D)");
}

// ---- a speech breaks between its blocks, never after a parenthetical or the cue
{
  n = 0;
  const speech = [B('character', 'JANA'), B('dialogue', 'One line here.\nTwo lines here.'), B('parenthetical', '(beat)'), B('dialogue', 'Short.\nA.\nB.\nC.\nD.\nEnd.')];
  // 2 + 1 + 6 = 9 lines of speech.
  const blocks = [...fill(23), ...speech]; // 45 used: room 54 − 45 − 1 − 1 − 1 = 6 → 2 + 1 + 3 lines of the second dialogue
  const p = paginate(blocks, 'letter');
  const sps = [...p.splits.entries()].map(([i, l]) => [i, l[0].offset, l[0].more]);
  eq('breaks inside the second dialogue (at a line break)', sps, [[26, 13, true]]);
  const tighter = [...fill(24), ...speech]; // 47 used: room 4 → 2 (first dialogue) fits, (beat) + 2 lines = 5 does not
  const t = paginate(tighter, 'letter');
  const tl = [...t.splits.entries()].map(([i, l]) => [i, l[0].offset]);
  eq('breaks between the blocks after a dialogue', tl, [[26, 0]]);
  eq('the parenthetical starts page 2', t.blockPage.slice(24), [1, 1, 2, 2]);
  const none = [...fill(25), ...speech]; // 49 used: room 2 – the first dialogue alone would leave (MORE)… ok? 49+1+1+2+1 = 54
  eq('exactly 2 lines of room: still breaks', paginate(none, 'letter').splits.size, 1);
  const no = [...fill(26), ...speech]; // 51 used: room 0
  const np = paginate(no, 'letter');
  eq('no room: the whole speech moves (cue never alone)', [np.breaks.has(26), np.splits.size], [true, 0]);
}

// ---- a scene heading never stays alone at the bottom
{
  n = 0;
  const blocks = [...fill(24), B('scene', 'INT. BYT - NOC'), B('character', 'PETR'), B('dialogue', 'word '.repeat(26) + 'end.')];
  // 47 used + 2 (heading) = 49; the speech (1 + 1 + 4) does not fit and can't break: heading moves with it.
  const p = paginate(blocks, 'letter');
  eq('heading moves with the speech', [p.breaks.has(24), p.breaks.has(25), p.blockPage.slice(24)], [true, false, [2, 2, 2]]);
  const a = [...fill(25), B('scene', 'INT. BYT - NOC'), B('action', 'word '.repeat(30).trim())]; // a 3-line action that can't break
  const q = paginate(a, 'letter');
  eq('heading moves with an action that can\'t break', [q.breaks.has(25), q.blockPage.slice(25)], [true, [2, 2]]);
  // A heading on top of a page and a speech taller than the rest of the page without a sentence end: it
  // breaks between lines rather than leave the heading alone on its page.
  const tall = [B('scene', 'INT. BYT - NOC'), B('character', 'PETR'), B('dialogue', 'word '.repeat(400) + 'end.')];
  const tp = paginate(tall, 'letter');
  eq('a heading on top of a page is never left alone (speech)', [tp.breaks.size, tp.blockPage.slice(0, 3), !!tp.splits.get(2)?.[0].more], [0, [1, 1, 1], true]);
  const tallA = [...fill(20), B('scene', 'INT. BYT - NOC'), B('action', 'word '.repeat(640) + 'end.')]; // 54 lines: with the heading taller than a page
  const ta = paginate(tallA, 'letter', undefined, STANDARD_RULES);
  eq('… nor with an action under it', [ta.breaks.has(20), ta.blockPage[20] === ta.blockPage[21], !!ta.splits.get(21)], [true, true, true]);
}

// ---- a very long speech over three pages
{
  n = 0;
  const s = 'This goes on and on and on and on. ';
  const blocks = [B('character', 'MONOLOG'), B('dialogue', s.repeat(130).trim())]; // a sentence a line: 130 lines = 52 + 52 + 26
  const p = paginate(blocks, 'letter');
  const sp = p.splits.get(1) ?? [];
  eq('two page breaks, each with (MORE) and (CONT\'D)', [sp.length, sp.every((x) => x.more && x.contd === `MONOLOG ${CONTD_TEXT}`)], [2, true]);
  eq('pages follow each other', sp.map((x) => x.page), [2, 3]);
  eq('page count', p.pageCount, 3);
  // Every page full but for (MORE): 54 = cue + lines + (MORE) + pad.
  const starts = [0, ...sp.map((x) => x.offset)];
  const onPage = starts.slice(0, -1).map((a, k) => textLines(blocks[1].text.slice(a, starts[k + 1]).trimEnd(), 35) + 1 + 1 + sp[k].pad);
  eq('each page: cue + dialogue + (MORE) + pad = 54', onPage, [54, 54]);
}

// ---- the project's rules
{
  eq('no layout: the standard', pageRules({}), STANDARD_RULES);
  eq('Modern and anywhere', pageRules({ pageLayout: { top: 1, bottom: 1, lpi: 6, width: 61, breakAnywhere: true } }), { width: 61, anywhere: true });
  eq('a stray value is the standard', pageRules({ pageLayout: { top: 1, bottom: 1, lpi: 6, width: 70 as 61, breakAnywhere: 'yes' as unknown as true } }), STANDARD_RULES);
  eq('validation keeps the rules', cleanPageLayout({ top: 1, bottom: 1, lpi: 6, width: 61, breakAnywhere: true }), { top: 1, bottom: 1, lpi: 6, width: 61, breakAnywhere: true });
  eq('validation drops a wrong width', cleanPageLayout({ top: 1, bottom: 1, lpi: 6, width: 60 }), undefined);
  eq('standard rules and geometry = no section', cleanPageLayout({ top: 1, bottom: 1, lpi: 6, breakAnywhere: false }), undefined);
}

// ---- the schedule's eighths count Modern lines at 61 characters
{
  n = 0;
  const acts = [B('scene', 'INT. X - DEN'), ...Array.from({ length: 40 }, () => B('action', 'x'.repeat(61)))];
  const all = { start: 0, end: acts.length };
  eq('eighths follow the width preset', sceneEighths(acts, all, 'letter', undefined, { width: 61, anywhere: false }) < sceneEighths(acts, all, 'letter'), true);
}

// ---- consistency over random scripts: every block placed, pages ascending, (CONT'D) only after (MORE)
{
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const words = ['rain', 'window.', 'He', 'walks', 'away!', 'Why?', 'the', 'door', 'slowly', 'opens.'];
  const para = (k: number) => Array.from({ length: k }, () => words[Math.floor(rnd() * words.length)]).join(' ');
  let ok = true;
  for (let run = 0; run < 30; run++) {
    n = 0;
    const blocks: Block[] = [];
    for (let k = 0; k < 120; k++) {
      const r = rnd();
      if (r < 0.1) blocks.push(B('scene', 'INT. ROOM - DAY'));
      else if (r < 0.4) blocks.push(B('action', para(5 + Math.floor(rnd() * 120))));
      else {
        blocks.push(B('character', 'ANNA'));
        if (rnd() < 0.3) blocks.push(B('parenthetical', '(quietly)'));
        blocks.push(B('dialogue', para(3 + Math.floor(rnd() * 150))));
      }
    }
    const rules = { width: rnd() < 0.5 ? 60 : 61, anywhere: rnd() < 0.5 } as const;
    const p = paginateLines(blocks, 30 + Math.floor(rnd() * 30), undefined, rules);
    for (let i = 0; i < blocks.length; i++) if (!(p.blockPage[i] >= 1)) ok = false;
    for (let i = 1; i < blocks.length; i++) if (p.blockPage[i] < p.blockPage[i - 1]) ok = false;
    for (const [i, l] of p.splits) {
      let last = 0;
      for (const s of l) {
        if (s.offset < last || s.offset >= blocks[i].text.length || (s.offset === 0 && l.length > 1 && s !== l[0])) ok = false;
        if (!!s.more !== !!s.contd) ok = false;
        if (s.more && blocks[i].type !== 'dialogue' && blocks[i].type !== 'parenthetical') ok = false;
        last = s.offset;
      }
      if (p.breaks.has(i) && l[0].offset === 0) ok = false;
    }
    // A cue never ends a page: the block after a cue is on its page.
    for (let i = 0; i + 1 < blocks.length; i++) if (blocks[i].type === 'character' && p.blockPage[i + 1] !== p.blockPage[i]) ok = false;
    if (p.pageCount < (p.blockPage[blocks.length - 1] ?? 1)) ok = false;
  }
  eq('random scripts: consistent pagination', ok, true);
}

// ---- speed: a script of 120+ pages
{
  n = 0;
  const lorem = 'He walks to the window. The rain hits the glass hard! Is anyone out there? She does not answer. ';
  const blocks: Block[] = [];
  for (let s = 0; s < 100; s++) {
    blocks.push(B('scene', `INT. ROOM ${s} - NIGHT`));
    blocks.push(B('action', lorem.repeat(1 + (s % 4)).trim()));
    for (let d = 0; d < 6; d++) {
      blocks.push(B('character', d % 2 ? 'JOHN' : 'MARY'));
      if (d % 3 === 0) blocks.push(B('parenthetical', '(quietly)'));
      blocks.push(B('dialogue', lorem.repeat(1 + ((s + d) % 5)).trim()));
    }
  }
  const p = paginate(blocks, 'letter');
  const time = (bs: Block[]) => {
    paginate(bs, 'letter');
    let best = Infinity;
    for (let r = 0; r < 5; r++) {
      const t0 = performance.now();
      for (let i = 0; i < 4; i++) paginate(bs, 'letter');
      best = Math.min(best, (performance.now() - t0) / 4);
    }
    return best;
  };
  const ms = time(blocks);
  const four = [...blocks, ...blocks, ...blocks, ...blocks];
  const ms4 = time(four);
  console.log(`OK   (speed) ${p.pageCount} pages, ${blocks.length} blocks: ${ms.toFixed(1)} ms per pagination; 4× the script ${ms4.toFixed(1)} ms`);
  eq('a 120+ page script paginates', p.pageCount >= 120, true);
  // Linear in the script's length (whatever the machine): breaking blocks never makes it grow faster.
  eq('… in linear time (4× the script: under 8× the time)', ms4 < ms * 8, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
