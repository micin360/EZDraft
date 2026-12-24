// Element types shot, general text and act break (#297, D-153): data, write level, the D-114 notice,
// pagination, autocomplete, FDX and Fountain both ways, the script check, statistics and the type bar's folding.
import * as Y from 'yjs';
import { docWriteLevel, SyncEngine } from '../src/cloud/engine';
import { APP_LEVEL, contentLevel, copyRev, droppedParts, nextRev, withContentLevelJson } from '../src/caps';
import { suggestions } from '../src/autocomplete';
import { foldFrom, typeShortcut } from '../src/elementbar';
import { inParens, parenRevs, parseFdx, toFdx } from '../src/fdx';
import { countTypes } from '../src/scriptimport';
import { layoutToScript } from '../src/layoutimport';
import { isActText, parseFountain, toFountain } from '../src/fountain';
import { breaksPage, GEOMETRY, paginateLines, SPACE_BEFORE } from '../src/paginate';
import { applyFix, checkScript } from '../src/scriptcheck';
import { scriptStats, statsCsv } from '../src/scriptstats';
import { deleteScene, getScenes, moveScene } from '../src/scenes';
import { sceneEighths } from '../src/schedule';
import { sidesLayout } from '../src/sides';
import { merge3 } from '../src/local/merge';
import { paginate } from '../src/paginate';
import { olderNoticeText } from '../src/notices';
import { ELEMENT_LABELS, ELEMENT_ORDER, ELEMENTS_LEVEL, emptyMeta, hasNewElements, NEW_ELEMENTS, newProject, normalizeProject, type Block, type ElementType } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
let n = 0;
const bl = (rows: [ElementType, string][]): Block[] => rows.map(([type, text]) => ({ id: `b${++n}`, type, text }));
const shape = (bs: Block[]) => bs.map((b) => [b.type, b.text]);

// ---- data
eq('the new types are known, after the six (Ctrl/⌘+7…9)', NEW_ELEMENTS.map((t) => ELEMENT_ORDER.indexOf(t) + 1), [7, 8, 9]);
eq('labels', NEW_ELEMENTS.map((t) => ELEMENT_LABELS[t]), ['Záběr', 'Obecný', 'Nový akt']);
eq('shortcuts named by place', NEW_ELEMENTS.map(typeShortcut), ['Ctrl/⌘+7', 'Ctrl/⌘+8', 'Ctrl/⌘+9']);
{
  const raw = { blocks: [{ id: 'a', type: 'act', text: 'AKT 2' }, { id: 's', type: 'shot', text: 'detail' }, { id: 'g', type: 'general', text: 'Titulek' }, { id: 'x', type: 'bogus', text: 'pryč' }] };
  const p = normalizeProject(JSON.parse(JSON.stringify(raw)));
  eq('normalizeProject keeps the new types (as data), still drops an unknown one', shape(p.blocks), [['act', 'AKT 2'], ['shot', 'detail'], ['general', 'Titulek']]);
  eq('round trip through JSON unchanged', shape(normalizeProject(JSON.parse(JSON.stringify(p))).blocks), shape(p.blocks));
}

// ---- write level (D-099 / D-144 pattern)
{
  const plain = { ...newProject(), rev: { updatedAt: 1, version: 1, rw: 5 } };
  const withShot = { ...plain, blocks: bl([['scene', 'INT. BYT - DEN'], ['shot', 'DETAIL']]) };
  eq('level 13 of this app (the format number from then on, D-185)', [APP_LEVEL >= ELEMENTS_LEVEL, ELEMENTS_LEVEL], [true, 13]);
  eq('hasNewElements: only with a new type', NEW_ELEMENTS.map((t) => hasNewElements({ blocks: bl([[t, 'x']]) })).concat(hasNewElements(plain)), [true, true, true, false]);
  // D-185: the format number for every project – with a new element or without.
  eq('contentLevel: the format number with a new element and without', [contentLevel(withShot), contentLevel(plain), contentLevel({ blocks: bl([['act', '']]) })], [APP_LEVEL, APP_LEVEL, APP_LEVEL]);
  eq('nextRev: a project with a new element is written at the format number (older apps: read-only)', [nextRev(withShot, 5).rw, nextRev(plain, 5).rw], [APP_LEVEL, APP_LEVEL]);
  eq('copyRev: a copy too', copyRev(withShot as never)?.rw, APP_LEVEL);
}

// ---- a JSON downloaded as it is (backup, unsent, discarded, device copy): the stamp raised (G4)
{
  const j = JSON.stringify({ blocks: [{ id: 'a', type: 'shot', text: 'DETAIL' }], rev: { updatedAt: 3, version: 4, lv: 13, rw: 5 }, extra: 1 });
  const out = JSON.parse(withContentLevelJson(j)) as { rev: unknown; blocks: unknown; extra: unknown };
  eq('withContentLevelJson: rw raised, the rest kept', [out.rev, out.blocks, out.extra], [{ updatedAt: 3, version: 4, lv: 13, rw: APP_LEVEL }, [{ id: 'a', type: 'shot', text: 'DETAIL' }], 1]);
  const atFormat = JSON.stringify({ blocks: [{ id: 'a', type: 'action', text: 'x' }], rev: { updatedAt: 3, version: 4, rw: APP_LEVEL } });
  eq('withContentLevelJson: nothing to raise – the same text', withContentLevelJson(atFormat), atFormat);
  eq('withContentLevelJson: no stamp – one added', (JSON.parse(withContentLevelJson(JSON.stringify({ blocks: [{ id: 'a', type: 'act', text: '' }] }))) as { rev: { rw: number } }).rev.rw, APP_LEVEL);
  eq('withContentLevelJson: not a project / an image – unchanged', ['{', 'data:image/png;base64,AAAA', '[]', JSON.stringify({ a: 1 })].map((x) => withContentLevelJson(x) === x), [true, true, true, true]);
  eq('withContentLevelJson: a newer app\'s level never lowered', (JSON.parse(withContentLevelJson(JSON.stringify({ blocks: [{ id: 'a', type: 'shot', text: '' }], rev: { updatedAt: 1, version: 1, rw: APP_LEVEL + 1 } }))) as { rev: { rw: number } }).rev.rw, APP_LEVEL + 1);
}

// ---- shared document: the level comes in the same update as the new type (G4)
{
  const p = { ...newProject(), blocks: bl([['scene', 'INT. BYT - DEN'], ['action', 'detail']]) };
  const a = new SyncEngine('inline');
  a.seed(p);
  eq('a shared project seeded here: the format number (D-185)', docWriteLevel(a.doc), APP_LEVEL);
  a.doc.getMap('f').set('rw', JSON.stringify(5)); // as an older app's document
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
  const updates: Uint8Array[] = [];
  a.doc.on('update', (u: Uint8Array) => updates.push(u));
  const blocks = a.read(p).blocks.map((x) => ({ ...x }));
  blocks[1].type = 'shot';
  a.pushBlocks(blocks);
  eq('Ctrl+7 in the session: one update', updates.length, 1);
  Y.applyUpdate(b, updates[0]);
  const types = b.getArray<Y.Map<unknown>>('blocks').toArray().map((m) => m.get('type'));
  eq('… with the type and the format number together (an older client is read-only before it sees the type)', [types[1], docWriteLevel(b)], ['shot', APP_LEVEL]);
  updates.length = 0;
  blocks[1].type = 'action';
  a.pushBlocks(blocks);
  eq('back to action: the level stays (never lowered)', docWriteLevel(a.doc), APP_LEVEL);
  const c = new SyncEngine('inline');
  c.seed(p);
  c.doc.getMap('f').set('rw', JSON.stringify(5));
  c.pushBlocks(c.read(p).blocks.map((x) => ({ ...x, text: x.text + '!' })));
  eq('an edit without a new type: the format number too (D-185)', docWriteLevel(c.doc), APP_LEVEL);
}

// ---- the D-114 notice: an app without levels dropped the elements
{
  const base = JSON.stringify({ blocks: [{ id: 'a', type: 'shot', text: 'DETAIL' }], rev: { updatedAt: 1, version: 1, lv: 13, rw: 13 } });
  const older = JSON.stringify({ blocks: [{ id: 'b', type: 'action', text: 'x' }], rev: { updatedAt: 2, version: 2 } });
  const kept = JSON.stringify({ blocks: [{ id: 'a', type: 'shot', text: 'DETAIL' }], rev: { updatedAt: 2, version: 2 } });
  eq('droppedParts: elements gone', droppedParts(base, older), ['elements']);
  eq('droppedParts: still there', droppedParts(base, kept), []);
  eq('droppedParts: base without them – nothing', droppedParts(older, older), []);
  const mine = JSON.stringify({ blocks: [{ id: 'a', type: 'action', text: 'DETAIL' }], rev: { updatedAt: 2, version: 2, lv: 13, rw: 13 } });
  eq('droppedParts: the user changed the last one on this level – no false notice (G4)', droppedParts(base, mine), []);
  const lv11 = JSON.stringify({ blocks: [{ id: 'b', type: 'action', text: 'x' }], rev: { updatedAt: 2, version: 2, lv: 11, rw: 11 } });
  eq('droppedParts: an app of level 11 – they are missing', droppedParts(base, lv11), ['elements']);
  eq('the notice names them', olderNoticeText('local:x', ['elements']).includes('záběry, obecný text a nové akty'), true);
}

// ---- geometry and pagination
eq('geometry: full width, one line before', NEW_ELEMENTS.map((t) => [GEOMETRY[t], SPACE_BEFORE[t]]), NEW_ELEMENTS.map(() => [{ indent: 0, width: 6 }, 1]));
eq('only an act break starts a page', ELEMENT_ORDER.filter((t) => breaksPage({ type: t, text: 'AKT 2' })), ['act']);
eq('… not the end of an act (G4)', ['KONEC AKTU', 'Konec 1. aktu', 'END OF ACT ONE', '  end of act', 'AKT 2', ''].map((text) => breaksPage({ type: 'act', text })), [false, false, false, false, true, true]);
{
  const b = bl([['scene', 'INT. A - DEN'], ['action', 'x'], ['act', 'AKT 2'], ['scene', 'INT. B - DEN']]);
  const pag = paginateLines(b, 50);
  eq('act break on a new page with room left', [pag.blockPage, pag.breaks.get(2)?.page], [[1, 1, 2, 2], 2]);
  const first = bl([['act', 'AKT 1'], ['scene', 'INT. A - DEN']]);
  eq('first element: no empty page before it', paginateLines(first, 50).blockPage, [1, 1]);
  const pg = paginateLines(bl([['act', 'AKT 1'], ['act', 'AKT 2']]), 50);
  eq('each act its own page', [pg.pageCount, pg.blockPage], [2, [1, 2]]);
  const end = paginateLines(bl([['scene', 'INT. A - DEN'], ['action', 'x'], ['act', 'END OF ACT ONE'], ['act', 'ACT TWO'], ['scene', 'INT. B - DEN']]), 50);
  eq('the end of an act stays on its page, the next act starts one (no near-empty page)', end.blockPage, [1, 1, 1, 2, 2]);
  // With the #318 splitting: a long action breaks inside itself, the act after it still starts a page of its own.
  const long = Array.from({ length: 80 }, (_, k) => `Věta číslo ${k + 1} je o něčem.`).join(' ');
  const sp = paginateLines(bl([['scene', 'INT. A - DEN'], ['action', long], ['act', 'AKT 2'], ['scene', 'INT. B - DEN']]), 20);
  eq('split action, then the act on a new page', [sp.splits.has(1), sp.splits.has(2), sp.breaks.has(2), sp.blockPage[2] > sp.blockPage[1], sp.blockPage[3] === sp.blockPage[2]], [true, false, true, true, true]);
  eq('… the act starts at the top of the page after the action ends', sp.blockPage[2], Math.max(...(sp.splits.get(1) ?? []).map((s) => s.page)) + 1);
}
{
  // General text breaks across pages like action (#339): at a sentence end, no (MORE) / (CONT'D).
  const sent = 'Věta o něčem dlouhém, co se děje v místnosti a venku. ';
  const fill = (k: number): [ElementType, string][] => Array.from({ length: k }, () => ['action', 'x'] as [ElementType, string]);
  const rows = (t: ElementType): [ElementType, string][] => [...fill(6), [t, sent.repeat(12).trim()], ['scene', 'INT. B - DEN']];
  const act = paginateLines(bl(rows('action')), 20);
  const gen = paginateLines(bl(rows('general')), 20);
  const gs = gen.splits.get(6) ?? [];
  eq('general breaks where action does (setup: action breaks)', [act.splits.has(6), gs.map((s) => [s.offset, s.page, s.pad])], [true, (act.splits.get(6) ?? []).map((s) => [s.offset, s.page, s.pad])]);
  eq('… at the end of a sentence, without (MORE) / (CONT\'D), not moved whole', [gs.length, sent.repeat(12).slice(0, gs[0]?.offset).endsWith('. '), gs.some((s) => s.more || s.contd), gen.breaks.has(6), gen.blockPage[6]], [1, true, false, false, 1]);
  eq('… the same page count as action', gen.pageCount, act.pageCount);
  const any = paginateLines(bl(rows('general')), 20, undefined, { width: 60, anywhere: true });
  eq('… with the anywhere rule: between lines like action', (any.splits.get(6) ?? []).map((s) => s.offset), (paginateLines(bl(rows('action')), 20, undefined, { width: 60, anywhere: true }).splits.get(6) ?? []).map((s) => s.offset));
  const tight = paginateLines(bl([...fill(10), ['general', sent.repeat(12).trim()]]), 20);
  eq('… under 2 lines left: moved whole as before', [tight.splits.has(10), tight.breaks.has(10)], [false, true]);
  const shot = paginateLines(bl(rows('shot')), 20);
  eq('a shot is still not broken', [shot.splits.has(6), shot.breaks.has(6)], [false, true]);
}

// ---- autocomplete: shots like transitions
{
  const s = suggestions('shot', 'DE', [{ type: 'shot', text: 'DETAIL RUKY' }]);
  eq('shot suggestions: defaults and the script\'s own', s.items, ['DETAIL', 'DETAIL RUKY']);
  eq('no suggestions for general / act', [suggestions('general', 'D', []).items, suggestions('act', 'A', []).items], [[], []]);
}

// ---- FDX
{
  const fdx = `<?xml version="1.0"?><FinalDraft DocumentType="Script" Version="5"><Content>
<Paragraph Type="New Act"><Text>ACT ONE</Text></Paragraph>
<Paragraph Type="Scene Heading"><Text>INT. BYT - DEN</Text></Paragraph>
<Paragraph Type="Shot"><Text>CLOSE ON</Text></Paragraph>
<Paragraph Type="General"><Text>Titulek</Text></Paragraph>
<Paragraph Type="Character"><Text>PETR</Text></Paragraph>
<Paragraph Type="Parenthetical"><Text>tiše</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>Ahoj.</Text></Paragraph>
<Paragraph Type="End of Act"><Text>END OF ACT ONE</Text></Paragraph>
<Paragraph Type="Cast List"><Text>PETR</Text></Paragraph>
</Content></FinalDraft>`;
  const p = parseFdx(fdx);
  eq('FDX import: the new types, a parenthetical in brackets', shape(p.blocks), [['act', 'ACT ONE'], ['scene', 'INT. BYT - DEN'], ['shot', 'CLOSE ON'], ['general', 'Titulek'], ['character', 'PETR'], ['parenthetical', '(tiše)'], ['dialogue', 'Ahoj.'], ['act', 'END OF ACT ONE'], ['action', 'PETR']]);
  const out = toFdx(emptyMeta(), p.blocks);
  eq('FDX export: Shot, General, New Act', ['Type="Shot"', 'Type="General"', 'Type="New Act"'].map((t) => out.includes(t)), [true, true, true]);
  eq('FDX round trip keeps the types', shape(parseFdx(out).blocks).map((x) => x[0]), shape(p.blocks).map((x) => x[0]));
  eq('FDX export: the end of an act as End of Act, shots and acts in capitals (G4)', [out.includes('Type="End of Act"'), toFdx(emptyMeta(), bl([['shot', 'detail'], ['act', 'akt 2']])).match(/<Text>[^<]*<\/Text>/g)], [true, ['<Text>DETAIL</Text>', '<Text>AKT 2</Text>']]);
  // Revision marks of a parenthetical without brackets follow its text into the brackets (FDX revisions, #301).
  const rv = parseFdx('<FinalDraft><Content><Paragraph Type="Character"><Text>PETR</Text></Paragraph><Paragraph Type="Parenthetical"><Text>  </Text><Text RevisionID="1">tiše</Text></Paragraph><Paragraph Type="Dialogue"><Text>Ahoj.</Text></Paragraph></Content></FinalDraft>');
  const pb = rv.blocks[1];
  const mk = rv.revisions?.marks?.[pb.id]?.m;
  eq('a parenthetical\'s revision mark on its words inside the brackets', [pb.text, mk?.map(([a, b]) => pb.text.slice(a, b))], ['(tiše)', ['tiše']]);
  eq('parenRevs: shifted by the added „(“, minus the leading spaces, clipped to the brackets', [parenRevs([[0, 6, 'r']], '  tiše', '(tiše)'), parenRevs([[0, 2, 'r']], '  tiše', '(tiše)'), parenRevs([[0, 5, 'r']], '(tiše', '(tiše)')], [[[1, 5, 'r']], [], [[0, 5, 'r']]]);
  eq('inParens', [inParens('tiše'), inParens('(tiše)'), inParens('(tiše'), inParens('tiše)'), inParens(''), inParens('  ')], ['(tiše)', '(tiše)', '(tiše)', '(tiše)', '', '  ']);
}

// ---- other imports (#301): a Word style naming the new types, the preview's counts
{
  const ls = [{ text: 'INT. BYT - DEN', indent: 0, para: true, hint: 'scene' as const }, { text: 'DETAIL', indent: 0, para: true, hint: 'shot' as const }, { text: 'Titulek', indent: 0, para: true, hint: 'general' as const }, { text: 'AKT 2', indent: 0, para: true, hint: 'act' as const }];
  eq('a Word style names shot, general text and act break', layoutToScript(ls).blocks.map((b) => b.type), ['scene', 'shot', 'general', 'act']);
  const c = countTypes(bl([['shot', 'a'], ['shot', 'b'], ['act', 'c'], ['general', 'd']]));
  eq('import preview counts every type (no NaN)', [c.shot, c.act, c.general, c.scene], [2, 1, 1, 0]);
}

// ---- Fountain (no shot / general there: forced action; an act break as centred text)
{
  const blocks = bl([['act', 'Akt 2'], ['scene', 'INT. BYT - DEN'], ['shot', 'detail ruky'], ['general', 'INT. jako text'], ['action', 'Petr sedí.']]);
  const f = toFountain(emptyMeta(), blocks);
  eq('Fountain export', f.includes('>AKT 2<') && f.includes('!DETAIL RUKY') && f.includes('!INT. jako text'), true);
  eq('Fountain round trip: the act back, shot and general as action (Fountain has neither)', shape(parseFountain(f).blocks), [['act', 'AKT 2'], ['scene', 'INT. BYT - DEN'], ['action', 'DETAIL RUKY'], ['action', 'INT. jako text'], ['action', 'Petr sedí.']]);
  eq('isActText', ['AKT 2', '1. AKT', 'KONEC AKTU', 'ACT ONE', 'END OF ACT TWO', 'THE END', 'AKTOVKA', 'KONEC'].map(isActText), [true, true, true, true, true, false, false, false]);
  eq('other centred text stays action', shape(parseFountain('>THE END<\n').blocks), [['action', 'THE END']]);
  eq('isActText: no match inside a word', ['CONTACT', 'REACT', 'AKTA', 'FAKT'].map(isActText), [false, false, false, false]);
  eq('isActText: TV parts – only the whole line (N3)', ['TEASER', 'Cold Open', 'COLD  OPEN', 'tag', 'PROLOG', 'Prologue', 'EPILOG', 'EPILOGUE', 'PROLOGU', 'TEASER TRAILER', 'THE TAG', 'TAGY', 'OPEN'].map(isActText), [true, true, true, true, true, true, true, true, false, false, false, false, false]);
  eq('… read back as act breaks', shape(parseFountain('>TEASER<\n\n>COLD OPEN BY<\n').blocks).map((x) => x[0]), ['act', 'action']);
  const multi = toFountain(emptyMeta(), bl([['shot', 'detail\n\npetr\nsedí']]));
  eq('a shot of several paragraphs: each forced – no character read from it (G4)', shape(parseFountain(multi).blocks).map((x) => x[0]), ['action', 'action']);
}

// ---- script check
{
  const p = { ...newProject(), blocks: bl([['shot', 'DETAIL'], ['scene', 'INT. A - DEN'], ['action', 'x'], ['act', 'AKT 2'], ['scene', 'INT. B - DEN'], ['shot', 'POHLED'], ['act', '']]) };
  const r = checkScript(p);
  const kinds = (k: string) => r.findings.filter((f) => f.kind === k).map((f) => f.blockId);
  eq('a shot before the first scene is a tip; later shots fine', kinds('shot-no-scene'), [p.blocks[0].id]);
  eq('an empty act break: an extra line (with its fix)', kinds('blank-line'), [p.blocks[6].id]);
  eq('an act break ends the scene before it: no empty-scene, no content of it', kinds('empty-scene'), []);
  const f = r.findings.find((x) => x.kind === 'shot-no-scene')!;
  eq('fix: the shot becomes action, text kept', shape(applyFix(p, f)!.blocks).slice(0, 1), [['action', 'DETAIL']]);
  const e = { ...newProject(), blocks: bl([['scene', 'INT. A - DEN'], ['act', 'AKT 2'], ['scene', 'INT. B - DEN'], ['action', 'y']]) };
  eq('a scene with only an act break after it is empty', checkScript(e).findings.filter((x) => x.kind === 'empty-scene').map((x) => x.blockId), [e.blocks[0].id]);
}

// ---- an act break is a boundary, no part of the scene before it (N1)
{
  const b = bl([['act', 'AKT 1'], ['scene', 'INT. A - DEN'], ['action', 'a'], ['act', 'AKT 2'], ['scene', 'INT. B - DEN'], ['action', 'b'], ['scene', 'INT. C - DEN'], ['action', 'c']]);
  const ids = (bs: Block[]) => bs.map((x) => x.text);
  const sc = getScenes(b);
  eq('scenes: the one before an act break ends at it', sc.map((s) => [s.start, s.end]), [[1, 3], [4, 6], [6, 8]]);
  eq('move the scene before an act break to the end: the act break stays', ids(moveScene(b, 0, 2)), ['AKT 1', 'INT. B - DEN', 'b', 'AKT 2', 'INT. C - DEN', 'c', 'INT. A - DEN', 'a']);
  eq('move a scene to the front: it crosses the act break, which stays in place', ids(moveScene(b, 2, 0)), ['AKT 1', 'INT. C - DEN', 'c', 'AKT 2', 'INT. A - DEN', 'a', 'INT. B - DEN', 'b']);
  eq('move back and forth = the start', ids(moveScene(moveScene(b, 0, 2), 2, 0)), ids(b));
  eq('delete the scene before an act break: the act break stays', ids(deleteScene(b, 0)), ['AKT 1', 'AKT 2', 'INT. B - DEN', 'b', 'INT. C - DEN', 'c']);
  const long = bl([['scene', 'INT. A - DEN'], ['action', 'a'], ['act', 'AKT 2']]);
  const plain = bl([['scene', 'INT. A - DEN'], ['action', 'a']]);
  eq('eighths: the act break no part of the scene', sceneEighths(long, getScenes(long)[0], 'a4'), sceneEighths(plain, getScenes(plain)[0], 'a4'));
  const side = bl([['scene', 'INT. A - DEN'], ['action', 'a'], ['act', 'AKT 2'], ['scene', 'INT. B - DEN'], ['action', 'b']]);
  const lay = sidesLayout(side, paginate(side, 'a4'), new Set([side[0].id]));
  eq('sides: the act break crossed out, its page (page 2) not printed', [lay.pages, [...lay.out].sort()], [[1], [2, 3, 4]]);
}

// ---- merging files: general text merged like action, with markers (N2)
{
  const base = { ...newProject(), blocks: bl([['scene', 'INT. A - DEN'], ['general', 'Titulek na začátku filmu.']]) };
  const l = JSON.parse(JSON.stringify(base));
  const r = JSON.parse(JSON.stringify(base));
  l.blocks[1].text = 'Titulek na úplném začátku filmu.';
  r.blocks[1].text = 'Titulek na začátku celého filmu.';
  eq('general: different places of one paragraph both kept', merge3(base, l, r).project.blocks[1].text, 'Titulek na úplném začátku celého filmu.');
  const l2 = JSON.parse(JSON.stringify(base));
  const r2 = JSON.parse(JSON.stringify(base));
  l2.blocks[1].text = 'Titulek A.';
  r2.blocks[1].text = 'Titulek B.';
  const t = merge3(base, l2, r2).project.blocks[1].text;
  eq('general: the same place changed on both sides – a marker in the text', [t.startsWith('Titulek A'), t.includes('druhá verze')], [true, true]);
}

// ---- statistics
{
  const b = bl([['act', 'AKT 1'], ['scene', 'INT. A - DEN'], ['shot', 'detail ruky'], ['general', 'jedna dvě'], ['action', 'tři'], ['character', 'PETR'], ['dialogue', 'čtyři pět'], ['shot', '']]);
  const s = scriptStats(b, getScenes(b), 'a4', { pageCount: 1, minutes: 1 });
  eq('shots and acts counted (with text), description words = action + shots + general', [s.shots, s.acts, s.actionWords, s.dialogueWords], [1, 1, 5, 2]);
  eq('scene words include shots and general', s.sceneRows[0].words, 7);
  const e = bl([['scene', 'INT. A - DEN'], ['act', ''], ['shot', '']]);
  const es = scriptStats(e, getScenes(e), 'a4', { pageCount: 1, minutes: 1 });
  eq('empty shots and acts not counted', [es.shots, es.acts], [0, 0]);
  eq('CSV rows only when there are some', [statsCsv(es, 'x').includes('Záběrů'), statsCsv(s, 'x').includes('Záběrů'), statsCsv(s, 'x').includes('Aktů')], [false, true, true]);
}

// ---- the type bar folds from the end
eq('foldFrom: fits – nothing folded', foldFrom([50, 50, 50], 60, 0), 3);
eq('foldFrom: folds until the room minus „Další“ covers the overflow', foldFrom([50, 50, 50, 50], 60, 30), 2);
eq('foldFrom: small overflow – still at least two folded (one frees less than „Další“)', foldFrom([50, 50, 50, 50], 60, 5), 2);
eq('foldFrom: keeps two', foldFrom([50, 50, 50, 50], 60, 1000), 2);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
