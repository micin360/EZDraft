// Locked pages (#345, D-169): locking changes nothing on the pages; new material flows onto A-pages (12A),
// new material before the first page makes A1, a page whose text is gone joins its number with the page
// before (11–12), a shortened page stays short, anchors inside a paragraph / speech move with local edits,
// anchors that no longer fit are skipped, and speed on a long script.
import { carryAnchors, inLabelRange, lockedPagesQuestion, lockToSend, labelNumbers, lastPageNumber, lockPages, pageLabel, pageLetters, pagesOf, paginateLocked, resolveAnchors, shiftAnchors } from '../src/pagelock';
import { paginateLines, STANDARD_RULES, type Pagination } from '../src/paginate';
import { normalizeProject, type Block, type ElementType, type PageLock } from '../src/types';
import { cpuMs } from './cputime';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let n = 0;
const B = (type: ElementType, text: string): Block => ({ id: `b${n++}`, type, text });
const R = STANDARD_RULES;
/** The pages of a pagination without the labels (compared with a plain one). */
const shape = (p: Pagination) => ({
  pageCount: p.pageCount,
  blockPage: p.blockPage,
  breaks: [...p.breaks].sort((a, b) => a[0] - b[0]).map(([i, b]) => [i, b.page, b.pad]),
  splits: [...p.splits].sort((a, b) => a[0] - b[0]).map(([i, l]) => [i, l.map((s) => [s.offset, s.page, s.pad, s.more ?? false, s.contd ?? ''])]),
  lastUsed: p.lastUsed,
  duals: (p.duals ?? []).map((d) => [d.start, d.mid, d.end, d.cols]),
  blockLine: p.blockLine,
});
const lock = (blocks: Block[], LPP: number): PageLock => lockPages(blocks, paginateLines(blocks, LPP, undefined, R))!;
const labels = (p: Pagination) => Array.from({ length: p.pageCount }, (_, i) => pageLabel(p, i + 1));

eq('letters: A, Z, AA, AB, AZ, BA', [1, 26, 27, 28, 52, 53].map(pageLetters), ['A', 'Z', 'AA', 'AB', 'AZ', 'BA']);

// Locking changes nothing: generated scripts with scenes, long action, long speeches, dual dialogues (#350, also
// broken across pages) and working notes (#341).
{
  const sentence = (k: number) => `Věta číslo ${k} se táhne přes celý řádek scénáře a ještě o kus dál.`;
  const script = (seed: number): Block[] => {
    let s = seed;
    const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    const out: Block[] = [];
    for (let k = 0; k < 120; k++) {
      const r = rnd();
      if (r < 0.15) out.push(B('scene', `INT. MÍSTO ${k} - DEN`));
      else if (r < 0.5) out.push(B('action', Array.from({ length: 1 + Math.floor(rnd() * 8) }, (_, j) => sentence(j)).join(' ')));
      else if (r < 0.55) out.push(B('note', `Poznámka ${k}`));
      else {
        const prev = out[out.length - 1];
        const cue = B('character', `POSTAVA ${k % 4}`);
        if ((prev?.type === 'dialogue' || prev?.type === 'parenthetical') && rnd() < 0.35) cue.dual = 1;
        out.push(cue);
        if (rnd() < 0.3) out.push(B('parenthetical', '(tiše)'));
        out.push(B('dialogue', Array.from({ length: 1 + Math.floor(rnd() * 10) }, (_, j) => sentence(j)).join(' ')));
        if (rnd() < 0.3) out.push(B('dialogue', sentence(99)));
      }
    }
    return out;
  };
  let same = 0;
  let total = 0;
  const bad: string[] = [];
  let pairs = 0;
  let brokenPairs = 0;
  for (const seed of [1, 7, 42, 99, 2026]) {
    for (const [LPP, rules] of [[20, R], [33, R], [55, R], [20, { ...R, splitDual: true }], [33, { ...R, splitDual: true }]] as const) {
      const blocks = script(seed);
      const plain = paginateLines(blocks, LPP, undefined, rules);
      const locked = paginateLocked(blocks, LPP, rules, lockPages(blocks, plain)!);
      total++;
      pairs += plain.duals?.length ?? 0;
      // A dual dialogue broken across pages: a page break inside a pair.
      if (plain.duals?.some((d) => [...plain.splits.keys(), ...plain.breaks.keys()].some((i) => i > d.start && i < d.end))) brokenPairs++;
      if (JSON.stringify(shape(plain)) === JSON.stringify(shape(locked))) same++;
      else bad.push(`${seed}/${LPP}${rules.splitDual ? 'd' : ''}`);
    }
  }
  eq(`locked = plain pagination right after locking (${total} scripts × page heights; mismatches: ${bad.join(' ') || 'none'})`, same, total);
  eq('… the scripts have dual dialogues, some broken across pages', [pairs > 0, brokenPairs > 0], [true, true]);
  const blocks = script(7);
  const p = paginateLocked(blocks, 33, R, lock(blocks, 33));
  eq('… labelled 1, 2, 3 …', labels(p).slice(0, 4), ['1', '2', '3', '4']);
  eq('… splits carry their page labels', [...p.splits.values()].flat().every((s) => s.label === String(s.page)), true);
}

// Short one-line actions: 3 on a page of 5 lines (1 + 2 + 2).
const acts = (k: number) => Array.from({ length: k }, (_, i) => B('action', `Akce ${i + 1}.`));
{
  const blocks = acts(9); // pages 1, 2, 3
  const l = lock(blocks, 5);
  eq('anchors: one per page', l.pages.map((a) => [a.b, a.o, a.p]), [[blocks[0].id, 0, 1], [blocks[3].id, 0, 2], [blocks[6].id, 0, 3]]);

  // New material on page 1: it flows onto 1A, page 2 starts where it did.
  const more = [...blocks.slice(0, 2), B('action', 'Nová.'), B('action', 'Další nová.'), ...blocks.slice(2)];
  const p = paginateLocked(more, 5, R, l);
  eq('added on page 1: 1, 1A, 2, 3', labels(p), ['1', '1A', '2', '3']);
  eq('… page 2 starts at its anchor', p.blockPage[more.indexOf(blocks[3])], 3);
  eq('… break labels for the editor', [...p.breaks.values()].map((b) => b.label), ['1A', '2', '3']);

  // A lot more: 1A, 1B.
  const lots = [...blocks.slice(0, 3), ...acts(6), ...blocks.slice(3)];
  eq('added two pages: 1, 1A, 1B, 2, 3', labels(paginateLocked(lots, 5, R, l)), ['1', '1A', '1B', '2', '3']);

  // Page 2's text gone: page 1 joins its number.
  const gone = [...blocks.slice(0, 3), ...blocks.slice(6)];
  eq('page 2 deleted: 1–2, 3', labels(paginateLocked(gone, 5, R, l)), ['1–2', '3']);

  // Page 2 shortened: it stays short, page 3 starts where it did.
  const short = [...blocks.slice(0, 4), ...blocks.slice(6)];
  const ps = paginateLocked(short, 5, R, l);
  eq('page 2 shortened: 1, 2, 3', labels(ps), ['1', '2', '3']);
  eq('… page 3 still starts with its first element', ps.blockPage[short.indexOf(blocks[6])], 3);

  // New material before page 1: A1.
  const before = [...acts(3), ...blocks];
  eq('added before page 1: A1, 1, 2, 3', labels(paginateLocked(before, 5, R, l)), ['A1', '1', '2', '3']);

  // After the last page: 3A.
  eq('added at the end: 3A', labels(paginateLocked([...blocks, ...acts(3)], 5, R, l)), ['1', '2', '3', '3A']);

  // The first element deleted: page 1's anchor is gone – its text still page 1.
  eq('page 1 anchor deleted: 1, 2, 3', labels(paginateLocked(blocks.slice(1), 5, R, l)), ['1', '2', '3']);

  // Page 3's text moved before page 2's: one of the two anchors no longer fits (skipped).
  const moved = [...blocks.slice(0, 3), ...blocks.slice(6), ...blocks.slice(3, 6)];
  eq('anchors out of order skipped', resolveAnchors(moved, l).map((a) => a.p), [1, 3]);

  // Everything deleted but one element: still a page.
  eq('one element left', labels(paginateLocked([B('action', 'x')], 5, R, l)), ['1']);
  eq('no element of the lock left: plain pages', labels(paginateLocked(acts(4), 5, R, l)), ['1', '2']);
}

// #511 (D-169): a whole locked page deleted – its number joins the page before („1–2“), in the middle and at the
// end, also when the deletion leaves its first element empty or joins the next page's first element into it.
{
  const blocks = acts(12); // pages 1 … 4
  const l0 = lock(blocks, 5);
  const fresh = () => JSON.parse(JSON.stringify(l0)) as PageLock;
  const textOf = (b: Block[]) => new Map(b.map((x) => [x.id, x.text]));
  // Page 2's elements removed: as before.
  eq('#511 page 2 deleted (its elements gone): 1–2, 3, 4', labels(paginateLocked([...blocks.slice(0, 3), ...blocks.slice(6)], 5, R, fresh())), ['1–2', '3', '4']);
  // Page 2 selected and deleted: its first element stays, empty (or a space) – on page 1 when it has room (pages
  // of 7 lines, 5 used).
  const emptied = [...blocks.slice(0, 3), { ...blocks[3], text: '' }, ...blocks.slice(6)];
  eq('#511 … its first element left empty: 1–2, 3, 4', labels(paginateLocked(emptied, 7, R, fresh())), ['1–2', '3', '4']);
  eq('#511 … only a space left: 1–2, 3, 4', labels(paginateLocked([...blocks.slice(0, 3), { ...blocks[3], text: ' ' }, ...blocks.slice(6)], 7, R, fresh())), ['1–2', '3', '4']);
  // The selection up to the start of page 3: page 3's first element joined into page 2's (which keeps its id).
  const joined = [...blocks.slice(0, 3), { ...blocks[3], text: blocks[6].text }, ...blocks.slice(7)];
  const lj = fresh();
  eq('#511 … joined with page 3\'s first element: page 3\'s anchor goes with its text', [carryAnchors(lj, textOf(blocks), joined, 'join'), lj.pages[2].b, lj.pages[2].o], [true, blocks[3].id, 0]);
  eq('#511 … 1–2, 3, 4 (not 1, 2–3, 4)', labels(paginateLocked(joined, 5, R, lj)), ['1–2', '3', '4']);
  // The last page deleted: the page before gets its number.
  eq('#511 the last page deleted (its elements gone): 1, 2, 3–4', labels(paginateLocked(blocks.slice(0, 9), 5, R, fresh())), ['1', '2', '3–4']);
  eq('#511 … its first element left empty: 1, 2, 3–4', labels(paginateLocked([...blocks.slice(0, 9), { ...blocks[9], text: ' ' }], 7, R, fresh())), ['1', '2', '3–4']);
  eq('#511 nothing deleted: 1 … 4; text added at the end: 4A', [labels(paginateLocked(blocks, 5, R, fresh())), labels(paginateLocked([...blocks, ...acts(3)], 5, R, fresh())).at(-1)], [['1', '2', '3', '4'], '4A']);
}

// A page moved to the end of a long script: only its own anchor is skipped – the pages after it keep their numbers.
{
  const blocks = acts(30); // pages 1 … 10, 3 actions each
  const l = lock(blocks, 5);
  const moved = [...blocks.slice(0, 6), ...blocks.slice(9), ...blocks.slice(6, 9)];
  const got = labels(paginateLocked(moved, 5, R, l));
  eq('page 3 moved to the end: 1, 2–3, 4 … 10 keep their numbers', ['4', '5', '6', '7', '8', '9', '10'].every((x) => got.includes(x)) && got[1] === '2–3', true);
  // An anchor inside a word (a collaborator's edit): snapped back to the word's start; past the end: skipped.
  const w = B('action', 'Jedna dvě tři.');
  eq('snapped to the start of its word', resolveAnchors([w], { pages: [{ b: w.id, o: 8, p: 1 }] }).map((a) => a.o), [6]);
  eq('past the end: skipped', resolveAnchors([w], { pages: [{ b: w.id, o: 99, p: 1 }] }).length, 0);
  // A speech made a dual dialogue after locking: an anchor inside the pair is skipped (the pair is never cut).
  const c1 = B('character', 'JANA');
  const d1 = B('dialogue', 'Ahoj.');
  const c2 = { ...B('character', 'PETR'), dual: 1 as const };
  const d2 = B('dialogue', 'Nazdar.');
  eq('an anchor inside a dual dialogue: skipped', resolveAnchors([c1, d1, c2, d2], { pages: [{ b: c1.id, o: 0, p: 1 }, { b: c2.id, o: 0, p: 2 }] }).map((a) => a.p), [1]);
  eq('… two anchors in one element and a gone one: in order, the gone one skipped', resolveAnchors([B('action', 'Jedna dvě tři čtyři.')], { pages: [{ b: 'nic', o: 0, p: 1 }] }).length, 0);
}

// Enter / Backspace: an anchor goes with its text into the new element, or into the element it joins.
{
  const lockOf = (b: string, o: number): PageLock => ({ pages: [{ b: 'x', o: 0, p: 1 }, { b, o, p: 2 }] });
  const text = 'První věta tady. Druhá věta tam.';
  const last = new Map([['x', 'Úvod.'], ['p', text]]);
  // Enter after „První věta tady.“ (17 characters with the space – the new element without it).
  const split = [{ id: 'x', type: 'action' as const, text: 'Úvod.' }, { id: 'p', type: 'action' as const, text: 'První věta tady.' }, { id: 'n', type: 'action' as const, text: 'Druhá věta tam.' }];
  const l = lockOf('p', 17);
  eq('split: the anchor goes into the new element', [carryAnchors(l, last, split, 'split'), l.pages[1].b, l.pages[1].o], [true, 'n', 0]);
  const l2 = lockOf('p', 23);
  carryAnchors(l2, last, split, 'split');
  eq('split: an anchor further on keeps its place in the text', [l2.pages[1].b, l2.pages[1].o], ['n', 6]);
  const l3 = lockOf('p', 6);
  eq('split: an anchor before the caret stays', [carryAnchors(l3, last, split, 'split'), l3.pages[1].b], [false, 'p']);
  eq('… a join phase moves nothing on a split', carryAnchors(lockOf('p', 17), last, split, 'join'), false);
  // Backspace at the start of „Druhá věta tam.“ joins it into the element before.
  const before = new Map([['x', 'Úvod.'], ['p', 'První věta tady. '], ['n', 'Druhá věta tam.']]);
  const joined = [{ id: 'x', type: 'action' as const, text: 'Úvod.' }, { id: 'p', type: 'action' as const, text: 'První věta tady. Druhá věta tam.' }];
  const j = lockOf('n', 6);
  eq('join: the anchor goes into the joined element', [carryAnchors(j, before, joined, 'join'), j.pages[1].b, j.pages[1].o], [true, 'p', 23]);
  const j0 = lockOf('n', 0);
  carryAnchors(j0, before, joined, 'join');
  eq('join: a page that started with the element starts where its text now is', [j0.pages[1].b, j0.pages[1].o], ['p', 17]);
  eq('… a split phase moves nothing on a join', carryAnchors(lockOf('n', 6), before, joined, 'split'), false);
  eq('no lock: nothing', carryAnchors(undefined, before, joined, 'join'), false);
  // #511: an element rewritten so that it happens to end with a deleted element's text – no join, nothing carried.
  const rewritten = [{ id: 'x', type: 'action' as const, text: 'Úvod.' }, { id: 'p', type: 'action' as const, text: 'Úplně jiná věta. Druhá věta tam.' }];
  eq('#511 a rewritten element ending with a deleted one\'s text: not a join', carryAnchors(lockOf('n', 0), before, rewritten, 'join'), false);
}

// The saved lock through the one validation (normalizeProject): anchors in order, offsets whole, junk dropped.
{
  const raw = { format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'x' }] };
  const read = (pageLock: unknown) => normalizeProject({ ...raw, pageLock }).pageLock;
  eq('a valid lock kept', read({ pages: [{ b: 'a', o: 0, p: 1 }, { b: 'a', o: 3, p: 2 }] }), { pages: [{ b: 'a', o: 0, p: 1 }, { b: 'a', o: 3, p: 2 }] });
  eq('pages out of order, bad offsets and junk dropped or zeroed', read({ pages: [{ b: 'a', o: -2, p: 2 }, { b: 'a', o: 1, p: 1 }, 'x', { b: '', p: 3 }, { b: 'a', o: 1.5, p: 4 }] }), { pages: [{ b: 'a', o: 0, p: 2 }, { b: 'a', o: 0, p: 4 }] });
  eq('not a lock / empty: none (an older file – nothing to unlock)', [read('x'), read({ pages: [] }), 'pageLock' in normalizeProject(raw)], [undefined, undefined, false]);
}

// Sending the lock to the shared document (#345): typing never undoes a colleague's unlock nor their anchors.
{
  const L = (...o: number[]) => JSON.stringify({ pages: o.map((x, i) => ({ b: `e${i}`, o: x, p: i + 1 })) });
  const base = L(0, 5, 0);
  eq('nothing changed there: this window’s value', lockToSend(base, L(0, 9, 0), base), L(0, 9, 0));
  eq('a new lock (nothing seen before): sent', lockToSend(undefined, L(0, 5), undefined), L(0, 5));
  eq('unlocked there, only an anchor moved here: stays unlocked (nothing sent)', lockToSend(base, L(0, 9, 0), undefined), null);
  eq('unlocked there, locked anew here: sent (the last one wins)', lockToSend(base, L(0, 5), undefined), L(0, 5));
  eq('anchors moved on both sides: theirs kept, mine onto them', lockToSend(base, L(0, 9, 0), L(0, 5, 4)), L(0, 9, 4));
  eq('the same anchor moved on both: theirs', lockToSend(base, L(0, 9, 0), L(0, 7, 0)), L(0, 7, 0));
  const relocked = JSON.stringify({ pages: [{ b: 'x', o: 0, p: 1 }] });
  eq('locked anew there, an anchor moved here: their lock (my anchor isn’t in it)', lockToSend(base, L(0, 9, 0), relocked), relocked);
  eq('unreadable values: this window’s', [lockToSend('x', L(0), 'y'), lockToSend(base, L(0, 9, 0), 'nonsense')], [L(0), L(0, 9, 0)]);
}

// A change of the paper / layout with locked pages: asked first when it adds A-pages or joined numbers (the first one the example).
{
  eq('A-pages added: asked, the first new one the example', lockedPagesQuestion(['1', '1A', '2', '3'], ['1', '1A', '2', '2A', '2B', '3']), 'Strany jsou zamčené – po změně vzniknou A-strany (například 2A). Změnit?');
  eq('a joined number added: asked', lockedPagesQuestion(['1', '2', '3'], ['1', '2–3'])?.includes('(například 2–3)'), true);
  eq('nothing new (fewer A-pages or the same): none', [lockedPagesQuestion(['1', '1A', '2'], ['1', '2']), lockedPagesQuestion(['1', '1A', '2'], ['1', '1A', '2'])], [null, null]);
  eq('only plain numbers added at the end: none (they are not A-pages)', lockedPagesQuestion(['1', '2'], ['1', '2', '3', '4']), null);
  eq('not locked (no labels): none', lockedPagesQuestion(undefined, undefined), null);
}

// The export's page range with locked pages (#335): by their numbers.
{
  eq('label numbers: 12, 12A, 11–12, A1', ['12', '12A', '11–12', 'A1'].map(labelNumbers), [[12, 12], [12, 12], [11, 12], [1, 1]]);
  const pag = { labels: ['1', '2', '2A', '3–4', '5'], pageCount: 5 };
  const pick = (from: number, to: number) => [1, 2, 3, 4, 5].filter((n) => inLabelRange([{ from, to }], pag, n)).map((n) => pageLabel(pag, n));
  eq('range 2: page 2 and its A-page', pick(2, 2), ['2', '2A']);
  eq('range 4: the joined 3–4', pick(4, 4), ['3–4']);
  eq('range 5-: from page 5', pick(5, Infinity), ['5']);
  eq('no labels: the physical pages', [1, 2, 3].filter((n) => inLabelRange([{ from: 2, to: 2 }], {}, n)), [2]);
  eq('no range: every page', inLabelRange(null, pag, 3), true);
  eq('the last page number: by the last label', [lastPageNumber(pag), lastPageNumber({ pageCount: 7 }), lastPageNumber({ labels: ['1', '1A'], pageCount: 2 })], [5, 7, 1]);
}

// An anchor inside a long paragraph moves with local edits.
{
  const long = B('action', Array.from({ length: 6 }, (_, i) => `Věta ${i + 1} je dost dlouhá, aby zabrala celý jeden řádek stránky.`).join(' '));
  const blocks = [B('action', 'Úvod.'), long, B('action', 'Konec.')];
  const plain = paginateLines(blocks, 5, undefined, R);
  const l = lock(blocks, 5);
  const inside = l.pages.find((a) => a.b === long.id && a.o > 0);
  eq('an anchor inside the paragraph', !!inside, true);
  const before = inside!.o;
  const text = long.text;
  // Text added before the anchor: it moves on.
  const added = 'Nové. ' + text;
  eq('shiftAnchors: moved by the inserted text', [shiftAnchors(l, long.id, text, added), inside!.o], [true, before + 6]);
  // Back: it moves back.
  shiftAnchors(l, long.id, added, text);
  eq('… and back', inside!.o, before);
  eq('text after the anchor: it stays', [shiftAnchors(l, long.id, text, text + ' Další.'), inside!.o], [false, before]);
  eq('unchanged: the same pages', JSON.stringify(shape(paginateLocked(blocks, 5, R, l))), JSON.stringify(shape(plain)));
  // The paragraph grew before the anchor: the page still starts at the anchor, the rest of page 1 flows on.
  const grown = [blocks[0], { ...long, text: added }, blocks[2]];
  shiftAnchors(l, long.id, text, added);
  const pg = paginateLocked(grown, 5, R, l);
  eq('grown before an inside anchor: the page starts at the same sentence', pg.splits.get(1)?.some((s) => grown[1].text.slice(s.offset).startsWith(text.slice(before)) && s.label === '2'), true);
  // An anchor offset past the text (the paragraph cut by a collaborator): skipped.
  eq('an anchor past the text is skipped', resolveAnchors([blocks[0], { ...long, text: 'Krátké.' }, blocks[2]], l).every((a) => a.o === 0), true);
}

// A speech locked across a page keeps „(MORE)“ / „(CONT'D)“.
{
  const speech = [B('scene', 'INT. BYT - DEN'), B('character', 'JANA'), B('dialogue', Array.from({ length: 8 }, (_, i) => `Věta ${i + 1} je dost dlouhá na řádek.`).join(' '))];
  const plain = paginateLines(speech, 8, undefined, R);
  const l = lock(speech, 8);
  const locked = paginateLocked(speech, 8, R, l);
  eq('a speech across a page: the same pages', JSON.stringify(shape(locked)), JSON.stringify(shape(plain)));
  eq("… with (MORE) / (CONT'D)", [...locked.splits.values()].flat().some((s) => s.more && s.contd === "JANA (CONT'D)"), true);
}

// A project: pagesOf picks the locked pages.
{
  const blocks = acts(9);
  const proj = { pageSize: 'a4' as const, pageLayout: undefined };
  const plain = pagesOf(proj, blocks);
  eq('pagesOf without a lock: no labels', plain.labels, undefined);
  const withLock = pagesOf({ ...proj, pageLock: lockPages(blocks, plain) }, blocks);
  eq('pagesOf with a lock: labelled', withLock.labels?.[0], '1');
}

// Speed: a 150-page script locked, then paginated (the thread's processor time, #363).
{
  const blocks: Block[] = [];
  for (let k = 0; k < 3000; k++) blocks.push(k % 10 === 0 ? B('scene', `INT. MÍSTO ${k} - DEN`) : k % 3 ? B('action', 'Akce na dva řádky, která se táhne přes celou šířku stránky a ještě dál.') : B('character', 'JANA'), ...(k % 3 === 0 && k % 10 ? [B('dialogue', 'Replika.')] : []));
  const l = lock(blocks, 55);
  const t0 = cpuMs();
  for (let k = 0; k < 10; k++) paginateLocked(blocks, 55, R, l);
  const ms = (cpuMs() - t0) / 10;
  const t1 = cpuMs();
  for (let k = 0; k < 10; k++) paginateLines(blocks, 55, undefined, R);
  const plainMs = (cpuMs() - t1) / 10;
  eq(`a long script: locked pagination under 4× the plain one + 20 ms (${ms.toFixed(1)} ms vs ${plainMs.toFixed(1)} ms)`, ms < plainMs * 4 + 20, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
