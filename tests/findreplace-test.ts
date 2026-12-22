// Najít a nahradit (#340, D-166): the pure logic – folding (case, diacritics) with offsets back to the
// original, whole words, element types and areas, keeping the case of a replacement, applying edits, the
// stored options, the keys of the find bar.
import { applyEdits, DEFAULT_FIND_OPTIONS, excerpt, findMatches, fold, keepCase, matchFrom, parseFindOptions, replaceEdits, writeFindOptions, type FindOptions } from '../src/findreplace';
import { counterText, findKey, occurrences } from '../src/findbar';
import { ELEMENT_ORDER, type Block } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const O = (p: Partial<FindOptions> = {}): FindOptions => ({ ...DEFAULT_FIND_OPTIONS, types: [], ...p });
const B = (id: string, text: string, type: Block['type'] = 'action', synopsis?: string): Block => ({ id, type, text, ...(synopsis ? { synopsis } : {}) });
const spans = (bs: Block[], q: string, o: FindOptions) => findMatches(bs, q, o).map((m) => `${m.blockId}/${m.field}:${m.start}-${m.end}`);

// ---- folding keeps the way back to the original offsets
{
  const f = fold('ČÁP', O());
  eq('lower case by Czech rules, letters decomposed (NFD)', f.text, 'čáp'.normalize('NFD'));
  eq('… both parts of č lead back to it', f.map, [0, 0, 1, 1, 2, 3]);
  const d = fold('kočka', O({ ignoreDiacritics: true }));
  eq('without diacritics: č → c', d.text, 'kocka');
  const dec = 'koc\u030Cka'; // a decomposed č
  const dd = fold(dec, O({ ignoreDiacritics: true }));
  eq('a decomposed letter: the mark dropped', dd.text, 'kocka');
  eq('… the offsets skip the mark', dd.map, [0, 1, 2, 4, 5, 6]);
  eq('match case and diacritics: the text as it is', fold('Ab', O({ matchCase: true })).text, 'Ab');
  const comp = 'kočka';
  eq('decomposed č in the text is found by a typed (composed) query', spans([B('x', dec)], comp, O()), ['x/text:0-6']);
  eq('… and a composed one by a decomposed query', spans([B('x', comp)], dec, O()), ['x/text:0-5']);
  eq('… with match case too', spans([B('x', dec)], comp, O({ matchCase: true })), ['x/text:0-6']);
  eq('a match never ends inside a letter (koc is not in koč…)', spans([B('x', dec), B('y', comp)], 'koc', O()), []);
  eq('… nor starts on its háček', spans([B('x', dec)], '\u030Cka', O()), []);
  eq('… without diacritics koc is in both', spans([B('x', dec), B('y', comp)], 'koc', O({ ignoreDiacritics: true })), ['x/text:0-4', 'y/text:0-3']);
  eq('an emoji (two code units) keeps both offsets', fold('a😀b', O()).map, [0, 1, 1, 3, 4]);
}

// ---- matches
{
  const bs = [B('s1', 'INT. KAVÁRNA – DEN', 'scene', 'Petr čeká v kavárně.'), B('a1', 'Petr sedí. PETR vstane, petrklíč.'), B('c1', 'PETR', 'character'), B('d1', 'Ahoj, Jano.', 'dialogue')];
  eq('case-insensitive by default, text then synopsis, script order', spans(bs, 'petr', O()), ['s1/synopsis:0-4', 'a1/text:0-4', 'a1/text:11-15', 'a1/text:24-28', 'c1/text:0-4']);
  eq('match case', spans(bs, 'Petr', O({ matchCase: true })), ['s1/synopsis:0-4', 'a1/text:0-4']);
  eq('whole words: petrklíč is not Petr', spans(bs, 'petr', O({ wholeWord: true })), ['s1/synopsis:0-4', 'a1/text:0-4', 'a1/text:11-15', 'c1/text:0-4']);
  eq('whole words across Czech letters (kavárně ≠ kavárn)', spans(bs, 'kavárn', O({ wholeWord: true })), []);
  eq('… a query ending with punctuation is a whole word too', spans(bs, 'Jano.', O({ wholeWord: true })), ['d1/text:6-11']);
  eq('without diacritics: kavarne finds kavárně', spans(bs, 'kavarne', O({ ignoreDiacritics: true })), ['s1/synopsis:12-19']);
  eq('… and the other way round: kávarna finds KAVÁRNA', spans(bs, 'kávarna', O({ ignoreDiacritics: true })), ['s1/text:5-12']);
  eq('with diacritics (default) kavarne finds nothing', spans(bs, 'kavarne', O()), []);
  eq('only the chosen element types', spans(bs, 'petr', O({ types: ['character'] })), ['s1/synopsis:0-4', 'c1/text:0-4']);
  eq('only the script (no synopses)', spans(bs, 'petr', O({ synopsis: false, types: ['scene', 'character'] })), ['c1/text:0-4']);
  eq('only the synopses', spans(bs, 'petr', O({ script: false })), ['s1/synopsis:0-4']);
  eq('a synopsis left on a non-scene element is not searched (not shown anywhere)', spans([B('x', 'a', 'action', 'Petr')], 'petr', O()), []);
  eq('an empty query finds nothing', spans(bs, '', O()), []);
  eq('matches never overlap (aa in aaaa = 2)', spans([B('x', 'aaaa')], 'aa', O()), ['x/text:0-2', 'x/text:2-4']);
  eq('the limit', findMatches([B('x', 'a'.repeat(50))], 'a', O(), 7).length, 7);
  eq('every type of the registry can be chosen (a new one too)', ELEMENT_ORDER.every((t) => spans([B('x', 'Q', t)], 'q', O({ types: [t] })).length === 1), true);
  eq('work notes (D-165) are script text: searched by default and can be chosen alone', [spans([B('n', 'Ověřit Petra', 'note')], 'petr', O()).length, spans([B('n', 'Petr', 'note'), B('a', 'Petr')], 'petr', O({ types: ['note'] }))], [1, ['n/text:0-4']]);
  eq('the new types (Záběr, Obecný, Nový akt) are searched by default', spans([B('a', 'X', 'shot'), B('b', 'X', 'general'), B('c', 'X', 'act')], 'x', O()).length, 3);
  eq('a soft line break inside an element is text like any other', spans([B('x', 'konec\nřádku')], 'řádku', O()), ['x/text:6-11']);
}

// ---- keeping the case
{
  eq('PETR → JAN', keepCase('PETR', 'Jan'), 'JAN');
  eq('Petr → Jan', keepCase('Petr', 'jan'), 'Jan');
  eq('petr → jan', keepCase('petr', 'Jan'), 'jan');
  eq('mixed (McPetr) → as typed', keepCase('McPetr', 'Jan'), 'Jan');
  eq('one capital letter → first capital', keepCase('A', 'ale'), 'Ale');
  eq('Czech letters: ČAS → ŽIVOT', keepCase('ČAS', 'život'), 'ŽIVOT');
  eq('Čas → Život', keepCase('Čas', 'život'), 'Život');
  eq('no letters → as typed', keepCase('123', 'Abc'), 'Abc');
  eq('an empty replacement stays empty', keepCase('Petr', ''), '');
  const bs = [B('a1', 'Petr a PETR a petr.')];
  const ms = findMatches(bs, 'petr', O());
  eq('replace edits keep the case of each match', replaceEdits(bs, ms, 'jan', O()).map((e) => e.text), ['Jan', 'JAN', 'jan']);
  eq('… or not (Zachovat velikost off)', replaceEdits(bs, ms, 'jan', O({ preserveCase: false })).map((e) => e.text), ['jan', 'jan', 'jan']);
  eq('… they expect what was found', replaceEdits(bs, ms, 'jan', O()).map((e) => e.expect), ['Petr', 'PETR', 'petr']);
}

// ---- applying edits
{
  const t = 'Petr a PETR a petr.';
  const es = [
    { start: 0, end: 4, expect: 'Petr', text: 'Jan' },
    { start: 7, end: 11, expect: 'PETR', text: 'JAN' },
    { start: 14, end: 18, expect: 'petr', text: 'jan' },
  ];
  eq('all applied, in any order', applyEdits(t, [es[2], es[0], es[1]]), { text: 'Jan a JAN a jan.', applied: 3 });
  eq('a span that no longer says what it expects is left', applyEdits(t, [{ ...es[0], expect: 'Pavel' }, es[1]]), { text: 'Petr a JAN a petr.', applied: 1 });
  eq('an overlapping span is left', applyEdits(t, [es[0], { start: 2, end: 6, expect: 'tr a', text: '' }]), { text: 'Jan a PETR a petr.', applied: 1 });
  eq('a span beyond the text is left', applyEdits('ab', [{ start: 1, end: 5, expect: 'b', text: 'x' }]), { text: 'ab', applied: 0 });
  eq('a replacement containing the query', applyEdits('a', [{ start: 0, end: 1, expect: 'a', text: 'aa' }]), { text: 'aa', applied: 1 });
}

// ---- the first match from the caret
{
  const bs = [B('s1', 'x', 'scene', 'x'), B('a1', 'x x'), B('a2', 'x')];
  const ms = findMatches(bs, 'x', O());
  const order = new Map(bs.map((b, i) => [b.id, i]));
  eq('no caret: the first', matchFrom(ms, order, null), 0);
  eq('caret in a1 after the first x: the second x of a1', matchFrom(ms, order, { blockId: 'a1', offset: 1 }), 3);
  eq('caret after the last: back to the first', matchFrom(ms, order, { blockId: 'a2', offset: 1 }), 0);
  eq('caret in the heading: its synopsis is after its text', matchFrom(ms, order, { blockId: 's1', offset: 1 }), 1);
  eq('no matches: -1', matchFrom([], order, null), -1);
}

// ---- stored options (D-067): validated
{
  eq('round trip', parseFindOptions(writeFindOptions(O({ matchCase: true, types: ['dialogue'] }))), O({ matchCase: true, types: ['dialogue'] }));
  eq('garbage → none (the default applies)', parseFindOptions('{x'), undefined);
  eq('an array → none', parseFindOptions('[]'), undefined);
  eq('unknown types dropped, wrong values default', parseFindOptions('{"types":["dialogue","bogus"],"matchCase":"yes"}'), O({ types: ['dialogue'] }));
  eq('every type chosen = all (a type added later is searched too)', parseFindOptions(JSON.stringify({ types: ELEMENT_ORDER })), O());
  eq('no area = the script', parseFindOptions('{"script":false,"synopsis":false}'), O({ script: true, synopsis: false }));
}

// ---- excerpt, counter, Czech plural
{
  eq('excerpt with ellipses', excerpt('a'.repeat(40) + 'XY' + 'b'.repeat(40), 40, 42, 5), ['…aaaaa', 'XY', 'bbbbb…']);
  eq('excerpt of a short text', excerpt('ab XY cd', 3, 5), ['ab ', 'XY', ' cd']);
  eq('counter', counterText(2, 17, false, 'x'), '3 z 17');
  eq('counter beyond the limit', counterText(0, 5000, true, 'x'), '1 z 5000+');
  eq('counter: nothing found', counterText(-1, 0, false, 'x'), 'Žádný výsledek');
  eq('counter: no query', counterText(-1, 0, false, ''), '');
  eq('1 výskyt / 3 výskyty / 5 výskytů', [occurrences(1), occurrences(3), occurrences(5), occurrences(22)], ['1 výskyt', '3 výskyty', '5 výskytů', '22 výskytů']);
}

// ---- keys (D-134: the letter the layout types)
{
  const k = (p: Partial<Parameters<typeof findKey>[0]>, mac = false) => findKey({ key: 'f', code: 'KeyF', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...p }, mac);
  eq('Ctrl+F = find', k({ ctrlKey: true }), 'find');
  eq('⌘+F on a Mac = find', k({ metaKey: true }, true), 'find');
  eq('Ctrl+F on a Mac is not find (Ctrl is not ⌘ there)', k({ ctrlKey: true }, true), null);
  eq('Ctrl+H = replace', k({ ctrlKey: true, key: 'h', code: 'KeyH' }), 'replace');
  eq('⌘+H on a Mac hides the app – not ours', k({ metaKey: true, key: 'h', code: 'KeyH' }, true), null);
  eq('⌘+⌥+F on a Mac = replace (⌥ types ƒ)', k({ metaKey: true, altKey: true, key: 'ƒ' }, true), 'replace');
  eq('Ctrl+Alt+F elsewhere (AltGr) = nothing', k({ ctrlKey: true, altKey: true }), null);
  eq('Ctrl+Shift+F = nothing', k({ ctrlKey: true, shiftKey: true }), null);
  eq('F3 = next', k({ key: 'F3', code: 'F3' }), 'next');
  eq('Shift+F3 = previous', k({ key: 'F3', code: 'F3', shiftKey: true }), 'prev');
  eq('a plain f = nothing', k({}), null);
  eq('composing = nothing', k({ ctrlKey: true, isComposing: true }), null);
  eq('Czech QWERTZ: the key labelled F is F', k({ ctrlKey: true, key: 'f', code: 'KeyF' }), 'find');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
