// Working notes in the script (#341, D-165): the element type, the shared document, pagination that never counts them, statistics, the script check, sides, Fountain [[ ]]
// both ways (alone on a line = a working note, inside a line = a ScriptNote), FDX leaves them out, the
// import's choice, and the margin layout of a printed page.
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { typeShortcut } from '../src/elementbar';
import { fdxLeftOut, parseFdx, toFdx } from '../src/fdx';
import { parseFountain, toFountain } from '../src/fountain';
import { blockLines, paginateLines } from '../src/paginate';
import { applyFix, checkScript } from '../src/scriptcheck';
import { colorMap } from '../src/scriptcolors';
import { buildOutline } from '../src/outline';
import { scriptStats } from '../src/scriptstats';
import { getScenes, scriptWords, characterStats } from '../src/scenes';
import { sceneEighths } from '../src/schedule';
import { sidesLayout } from '../src/sides';
import { applyImported, countTypes } from '../src/scriptimport';
import { merge3 } from '../src/local/merge';
import { boxLines, fullText, layoutMargin, MARGIN_FONTS, type MarginNote } from '../src/marginnotes';
import { ELEMENT_LABELS, ELEMENT_ORDER, emptyMeta, hasNotes, isNote, newProject, normalizeProject, type Block, type ElementType } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
let n = 0;
const bl = (rows: [ElementType, string][]): Block[] => rows.map(([type, text]) => ({ id: `b${++n}`, type, text }));
const shape = (bs: Block[]) => bs.map((b) => [b.type, b.text]);
const long = (k: number) => Array.from({ length: k }, (_, i) => `Věta číslo ${i + 1} je o něčem.`).join(' ');

// ---- data
eq('the working note is the tenth type (Ctrl/⌘+0)', [ELEMENT_ORDER.indexOf('note'), typeShortcut('note')], [9, 'Ctrl/⌘+0']);
eq('its own name (Poznámka is the parenthetical)', [ELEMENT_LABELS.note, ELEMENT_LABELS.parenthetical], ['Pracovní poznámka', 'Poznámka']);
eq('the other shortcuts unchanged', ['scene', 'act'].map((t) => typeShortcut(t as ElementType)), ['Ctrl/⌘+1', 'Ctrl/⌘+9']);
{
  const p = normalizeProject(JSON.parse(JSON.stringify({ blocks: [{ id: 'a', type: 'note', text: 'ověřit\nrok' }, { id: 'x', type: 'bogus', text: 'pryč' }] })));
  eq('normalizeProject keeps a note with its lines', shape(p.blocks), [['note', 'ověřit\nrok']]);
  eq('isNote / hasNotes', [isNote(p.blocks[0]), isNote(null), hasNotes(p), hasNotes(newProject())], [true, false, true, false]);
}

// ---- shared document: a note goes to a collaborator as a note (same version – no levels, owner 2026-12-22)
{
  const p = { ...newProject(), blocks: bl([['scene', 'INT. BYT - DEN'], ['action', 'detail']]) };
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
  const updates: Uint8Array[] = [];
  a.doc.on('update', (u: Uint8Array) => updates.push(u));
  const blocks = a.read(p).blocks.map((x) => ({ ...x }));
  blocks[1].type = 'note';
  a.pushBlocks(blocks);
  for (const u of updates) Y.applyUpdate(b, u);
  eq('the collaborator\'s document has the note', b.getArray<Y.Map<unknown>>('blocks').toArray().map((m) => m.get('type')), ['scene', 'note']);
  eq('read back as a note', a.read(p).blocks.map((x) => [x.type, x.text]), [['scene', 'INT. BYT - DEN'], ['note', 'detail']]);
}

// ---- pagination: notes never counted
{
  const text = bl([['scene', 'INT. A - DEN'], ['action', long(60)], ['character', 'PETR'], ['dialogue', long(20)], ['action', 'Konec.'], ['scene', 'INT. B - DEN'], ['action', long(30)]]);
  // The same script with notes everywhere: after the heading, inside the speech, at the end.
  const withNotes: Block[] = [];
  text.forEach((b, i) => {
    withNotes.push(b);
    if (i === 0 || i === 2 || i === 6) withNotes.push({ id: `n${i}`, type: 'note', text: long(10) });
  });
  for (const lpp of [20, 33, 54]) {
    const a = paginateLines(text, lpp);
    const b = paginateLines(withNotes, lpp);
    const ids = (m: Map<number, unknown>, bs: Block[]) => [...m].map(([k, v]) => [bs[k].id, v]);
    eq(`${lpp} lines: the same pages, breaks and splits with the notes`, [b.pageCount, ids(b.breaks, withNotes), ids(b.splits, withNotes), b.lastUsed], [a.pageCount, ids(a.breaks, text), ids(a.splits, text), a.lastUsed]);
    eq(`${lpp} lines: the text's pages and lines unchanged`, text.map((x) => [b.blockPage[withNotes.indexOf(x)], b.blockLine?.[withNotes.indexOf(x)]]), text.map((_, i) => [a.blockPage[i], a.blockLine?.[i]]));
    eq(`${lpp} lines: a note never has a break of its own`, withNotes.some((x, i) => x.type === 'note' && (b.breaks.has(i) || b.splits.has(i))), false);
  }
  eq('a note takes no lines', blockLines({ id: 'x', type: 'note', text: long(10) }), 0);
  // A note right before text that starts a new page stays at the bottom of the page before.
  const sp = paginateLines(bl([['scene', 'INT. A - DEN'], ['action', 'a'], ['note', 'n'], ['act', 'AKT 2'], ['action', 'b']]), 50);
  eq('a note before a page break: the page before, its last line', [sp.blockPage, sp.blockLine?.[2]], [[1, 1, 1, 2, 2], 3]);
  const solo = paginateLines(bl([['note', 'jen poznámka']]), 50);
  eq('only a note: one page, nothing counted', [solo.pageCount, solo.blockPage, solo.minutes], [1, [1], 0]);
  const tail = paginateLines(bl([['action', 'a'], ['note', 'konec']]), 50);
  eq('a note after the last text: the last page, after the last line', [tail.blockPage, tail.blockLine], [[1, 1], [0, 1]]);
  const lines = paginateLines(bl([['scene', 'INT. A - DEN'], ['action', 'a'], ['character', 'PETR'], ['parenthetical', '(tiše)'], ['dialogue', 'Ahoj.']]), 50);
  eq('blockLine: the line each element starts on', lines.blockLine, [0, 2, 4, 5, 6]);
}

// ---- eighths, words, statistics, check, scenes, sides
{
  const plain = bl([['scene', 'INT. A - DEN'], ['character', 'PETR'], ['dialogue', 'Ahoj tady.'], ['action', 'Odejde.']]);
  const noted = [plain[0], { id: 'n1', type: 'note' as const, text: long(15) }, plain[1], { id: 'n2', type: 'note' as const, text: 'jinak' }, plain[2], plain[3]];
  const sc = (bs: Block[]) => getScenes(bs)[0];
  eq('scene eighths unchanged by notes', sceneEighths(noted, sc(noted), 'letter'), sceneEighths(plain, sc(plain), 'letter'));
  eq('scriptWords leaves notes out', scriptWords(noted), scriptWords(plain));
  const words = (...texts: string[]) => scriptWords(texts.map((text, i) => ({ id: `w${i}`, type: 'action', text })));
  eq('scriptWords counts each text by itself, also again (#715)', [words('Petr jde.', 'Petr jde k oknu.', 'Petr jde.'), words('Petr jde k oknu a mlčí.', '')], [8, 6]);
  const pag = paginateLines(noted, 54);
  const st = scriptStats(noted, getScenes(noted), 'letter', pag);
  eq('statistics: words, and the speech goes on past a note', [st.words, st.characters.map((c) => [c.name, c.cues, c.words])], [scriptWords(plain), [['PETR', 1, 2]]]);
  eq('characterStats: the speech goes on past a note', characterStats(noted).map((c) => [c.name, c.words]), [['PETR', 2]]);
  const find = (bs: Block[]) => checkScript({ ...newProject(), blocks: bs }).findings.map((f) => f.kind);
  eq('the check reads the script as without notes (cue, note, dialogue is fine)', find(noted), find(plain));
  eq('the check: an empty note is no blank line', find([...plain, { id: 'n3', type: 'note', text: '' }]), find(plain));
  const lay = sidesLayout(noted, pag, new Set([sc(noted).id]));
  eq('sides: notes neither crossed out nor printed', [lay.out.has(1), lay.out.has(3), lay.pages], [false, false, [1]]);
  const two = bl([['scene', 'INT. A - DEN'], ['note', 'x'], ['scene', 'INT. B - DEN']]);
  eq('a note belongs to its scene (moves with it)', getScenes(two).map((s) => [s.start, s.end]), [[0, 2], [2, 3]]);
}

// ---- G4: colours, one-click fixes and the outline see past a note
{
  const bs = bl([['scene', 'INT. A - DEN'], ['character', 'PETR'], ['note', 'n'], ['dialogue', 'Ahoj.']]);
  const m = colorMap(bs, undefined, { characters: true });
  eq('the speech keeps its colour past a note', [!!m.get(bs[1].id), m.get(bs[3].id) === m.get(bs[1].id), m.has(bs[2].id)], [true, true, false]);
  const dup = bl([['scene', 'INT. A - DEN'], ['note', 'ponechat'], ['scene', 'INT. A - DEN'], ['action', 'x']]);
  const p = { ...newProject(), blocks: dup };
  const f = checkScript(p).findings.find((x) => x.kind === 'dup-heading');
  const r = f ? applyFix(p, f) : null;
  eq('a repeated heading with a note between: fixed, the note kept', r ? shape(r.blocks) : null, [['scene', 'INT. A - DEN'], ['note', 'ponechat'], ['action', 'x']]);
  const cue = bl([['scene', 'INT. A - DEN'], ['character', 'PETR'], ['note', 'n'], ['dialogue', 'Ahoj.']]);
  eq('a cue, a note, its reply: no „cue without dialogue“', checkScript({ ...newProject(), blocks: cue }).findings.some((x) => x.kind === 'cue-no-dialogue'), false);
  const only = { ...newProject(), blocks: bl([['note', 'jen poznámka']]) };
  eq('outline: a script of notes only has no pages', buildOutline(only, getScenes(only.blocks)).pageCount, 0);
}

// ---- merging files: a note's text is merged like action
{
  const base = { ...newProject(), blocks: [{ id: 'n', type: 'note' as const, text: 'Ověřit rok.' }] };
  const local = { ...base, blocks: [{ id: 'n', type: 'note' as const, text: 'Ověřit rok 1968.' }] };
  const remote = { ...base, blocks: [{ id: 'n', type: 'note' as const, text: 'Ověřit rok a místo.' }] };
  const m = merge3(base, local, remote);
  eq('both edits kept (a marker), still a note', [m.project.blocks[0].type, m.project.blocks[0].text.includes('1968'), m.project.blocks[0].text.includes('místo')], ['note', true, true]);
}

// ---- Fountain: alone on a line = a working note, inside a line = a ScriptNote
{
  const f = 'INT. BYT - DEN\n\n[[Ověřit, jestli byt\nmá balkon.]]\n\nPetr vejde. [[přepsat]]\n\nPETR\nAhoj.\n[[tady pauza]]\nJak se máš?\n\n  [[  na konci  ]]  \n';
  const p = parseFountain(f, { notes: true });
  eq('import: notes alone on their lines are working notes, a speech goes on past one', shape(p.blocks), [
    ['scene', 'INT. BYT - DEN'],
    ['note', 'Ověřit, jestli byt\nmá balkon.'],
    ['action', 'Petr vejde.'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj.'],
    ['note', 'tady pauza'],
    ['dialogue', 'Jak se máš?'],
    ['note', 'na konci'],
  ]);
  eq('… the one inside a line a ScriptNote on its element', p.notes.map((x) => [p.blocks.find((b) => b.id === x.blockId)?.text, x.text]), [['Petr vejde.', 'přepsat']]);
  eq('a paste (no ScriptNotes) still gets the working notes', parseFountain(f).blocks.filter((b) => b.type === 'note').length, 3);
  const back = parseFountain(toFountain(emptyMeta(), p.blocks)).blocks;
  eq('export → import: the same script (notes in place, inside the speech too)', shape(back), shape(p.blocks).map(([t, x]) => [t, t === 'action' ? 'Petr vejde.' : x]));
  const out = toFountain(emptyMeta(), bl([['action', 'a'], ['note', 'x ]] y\n\nz'], ['action', 'b']]));
  eq('export: „]]“ can’t close a note, a blank line inside it keeps it whole', [out.includes('[[x ] ] y\n  \nz]]'), shape(parseFountain(out).blocks)], [true, [['action', 'a'], ['note', 'x ] ] y\n\nz'], ['action', 'b']]]);
  eq('the mark of a note is never taken from a file', shape(parseFountain('A\u0001note:0\n\n[[n]]\n').blocks), [['action', 'Anote:0'], ['note', 'n']]);
  eq('two notes on one line are inside it (ScriptNotes), never working notes', parseFountain('Text\n\n[[a]] [[b]]\n', { notes: true }).blocks.some((b) => b.type === 'note'), false);
  // G4: a line of only a note reads as the empty line it used to leave (outside a speech) – foreign files.
  eq('cue, note, empty line: no cue (as before)', shape(parseFountain('PETR\n[[n]]\n\nText\n').blocks).map((x) => x[0]), ['action', 'note', 'action']);
  eq('action, note, heading: the heading recognised (as before)', shape(parseFountain('Akce.\n[[n]]\nINT. A - DEN\n').blocks).map((x) => x[0]), ['action', 'note', 'scene']);
  eq('cue, note, speech: still a speech', shape(parseFountain('PETR\n[[n]]\nAhoj.\n').blocks).map((x) => x[0]), ['character', 'note', 'dialogue']);
  eq('an empty [[ ]] alone makes no note', parseFountain('A\n\n[[   ]]\n\nB\n').blocks.some((b) => b.type === 'note'), false);
  const cueNote = bl([['character', 'PETR'], ['note', 'n'], ['parenthetical', '(tiše)'], ['dialogue', 'Ahoj.']]);
  eq('round trip: a note between a cue and its parenthetical', shape(parseFountain(toFountain(emptyMeta(), cueNote)).blocks), shape(cueNote));
  eq('an empty note is skipped in the export', toFountain(emptyMeta(), bl([['action', 'a'], ['note', '  ']])).includes('[['), false);
}

// ---- FDX: left out, said so
{
  const blocks = bl([['scene', 'INT. A - DEN'], ['note', 'tajné'], ['action', 'x']]);
  const xml = toFdx(emptyMeta(), blocks);
  eq('FDX export leaves the note out', [xml.includes('tajné'), shape(parseFdx(xml).blocks)], [false, [['scene', 'INT. A - DEN'], ['action', 'x']]]);
  eq('fdxLeftOut', [fdxLeftOut(blocks), fdxLeftOut(bl([['note', 'a'], ['note', 'b']])), fdxLeftOut(bl([['note', ' ']])), fdxLeftOut(bl([['action', 'a']]))], [
    'Pracovní poznámka se do FDX nepřenáší (Final Draft ji nezná) – zůstává v projektu a v exportu Fountain.',
    '2 pracovní poznámky se do FDX nepřenášejí (Final Draft je nezná) – zůstávají v projektu a v exportu Fountain.',
    null,
    null,
  ]);
}

// ---- import: notes left out = the working notes too
{
  const blocks = bl([['note', 'a'], ['action', 'x']]);
  const p = { ...newProject(), blocks: blocks.map((b) => ({ ...b })) };
  applyImported(p, { revisions: null, scriptNotes: [] }, { revisions: true, notes: false });
  eq('notes unticked: no working notes', shape(p.blocks), [['action', 'x']]);
  const q = { ...newProject(), blocks: bl([['note', 'a']]) };
  applyImported(q, { revisions: null, scriptNotes: [] }, { revisions: true, notes: false });
  eq('… never an empty script', shape(q.blocks), [['action', '']]);
  eq('the preview counts notes', countTypes(blocks).note, 1);
}

// ---- the margin of a printed page
{
  const N = (k: number, anchor: number, text: string): MarginNote => ({ n: k, anchor, text });
  const f0 = MARGIN_FONTS[0];
  const one = layoutMargin([N(1, 10, 'krátká')], 55);
  eq('one note: at its line, in full, the larger type', [one.places, one.font.size, one.more], [[{ n: 1, y: 10, mode: 'full', lines: 1 }], f0.size, null]);
  const two = layoutMargin([N(1, 10, long(3)), N(2, 11, 'b')], 55);
  const h1 = boxLines(fullText(N(1, 0, long(3))), f0) * f0.lh;
  eq('two close notes: the second below the first, never over it', [two.places[1].y >= two.places[0].y + h1, two.places.every((p) => p.mode === 'full')], [true, true]);
  const blocked = layoutMargin([N(1, 5, 'x')], 55, [[5, 6]]);
  eq('a scene number in the margin: the box goes below it', blocked.places[0].y, 6);
  const low = layoutMargin([N(1, 54, long(2))], 55);
  eq('a note at the bottom: moved up so it fits', [low.places[0].mode, low.places[0].y + low.places[0].lines * f0.lh <= 55], ['full', true]);
  // Many long notes on one page: a smaller type, then numbers pointing to the appendix – never past the page.
  const many = Array.from({ length: 30 }, (_, k) => N(k + 1, k, long(6)));
  const lay = layoutMargin(many, 55);
  const bottom = (p: { y: number; lines: number }) => p.y + p.lines * lay.font.lh;
  eq('too many: the smaller type', lay.font.size, MARGIN_FONTS[MARGIN_FONTS.length - 1].size);
  eq('… some in full, the rest pointing to the appendix', [lay.places.some((p) => p.mode === 'full'), lay.places.some((p) => p.mode !== 'full')], [true, true]);
  eq('… every box within the page', lay.places.filter((p) => p.mode !== 'none').every((p) => p.y >= 0 && bottom(p) <= 55 + 1e-9), true);
  const placed = lay.places.filter((p) => p.mode !== 'none').sort((a, b) => a.y - b.y);
  eq('… no two boxes overlap', placed.every((p, k) => k === 0 || p.y >= bottom(placed[k - 1]) - 1e-9), true);
  const none = lay.places.filter((p) => p.mode === 'none').length;
  eq('… notes without any box are counted in „+ n“ at the bottom', none ? lay.more?.n : null, none || null);
  if (lay.more) eq('… „+ n“ below every box', placed.every((p) => bottom(p) <= lay.more!.y + 1e-9), true);
  eq('every note is either in full or in the appendix (none lost)', lay.places.length, many.length);
  // A scene number on the last lines: „+ n“ goes above it, the boxes above „+ n“.
  const atNum = layoutMargin(many, 55, [[54, 55]]);
  const lb = (p: { y: number; lines: number }) => p.y + p.lines * atNum.font.lh;
  eq('„+ n“ never over a scene number', !!atNum.more && (atNum.more.y + atNum.font.lh <= 54 + 1e-9), true);
  eq('… the boxes above it, off the number', atNum.places.filter((p) => p.mode !== 'none').every((p) => lb(p) <= atNum.more!.y + 1e-9 && lb(p) <= 54 + 1e-9), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
