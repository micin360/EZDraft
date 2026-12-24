// Title page, intro pages, header and footer (#344, D-168): the placeholders, the header / footer of a page,
// the intro pages (split, joined, laid out over sheets), the step of Zpět / Znovu (only its fields, skipped
// when a collaborator changed one, unknown fields of meta kept), the file (nothing lost after a restart),
// the shared document, file merges and the exports to Fountain and Final Draft.
import * as Y from 'yjs';
import { applyMetaStep, expandTemplate, hasHeaderFooter, headerFooter, introLayout, introPages, joinIntro, metaField, metaStep, type HfValues } from '../src/titlepage';
import { linesPerPage } from '../src/paginate';
import { newProject, normalizeProject, type Project, type TitleMeta } from '../src/types';
import { SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { withoutMarkers } from '../src/conflicts';
import { toFountain, parseFountain, hasTitlePage } from '../src/fountain';
import { FDX_TABS, toFdx } from '../src/fdx';
import { scriptText } from '../src/scripttext';
import { cleanExportOptions, DEFAULT_EXPORT } from '../src/exportopts';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const project = (): Project => {
  const p = newProject([{ id: 'b1', type: 'action', text: 'Text.' }]);
  p.meta.title = 'Jméno';
  return p;
};
const V: HfValues = { pg: 7, pages: 92, title: 'Jméno', rev: 'Modrá', draft: '2. verze', date: '22. 12. 2026' };

// ---- placeholders
{
  eq('every placeholder', expandTemplate('{{title}} – {{pg}}/{{pages}} · {{rev}} · {{draft}} · {{date}}', V), 'Jméno – 7/92 · Modrá · 2. verze · 22. 12. 2026');
  eq('spaces and capitals inside the braces', expandTemplate('{{ PG }}.', V), '7.');
  eq('an unknown placeholder stays as written', expandTemplate('{{foo}} {pg} {{pg}', V), '{{foo}} {pg} {{pg}');
  eq('markup stays text', expandTemplate('<b>{{pg}}</b>', V), '<b>7</b>');
  eq('a value with $ patterns is inserted as is', expandTemplate('{{title}}', { ...V, title: '$& $1' }), '$& $1');
}

// ---- header and footer of a page
{
  const m: TitleMeta = { ...project().meta };
  eq('no templates: none (the page number as before)', [hasHeaderFooter(m), headerFooter(m, V)], [false, null]);
  m.hdrR = '{{pg}}.';
  m.ftrC = '{{title}}\n{{draft}}';
  eq('a page with templates', headerFooter(m, V), { header: { left: '', center: '', right: '7.' }, footer: { left: '', center: 'Jméno 2. verze', right: '' } });
  eq('the first page: none unless „i na první straně“', headerFooter(m, { ...V, pg: 1 }), null);
  m.hfFirst = '1';
  eq('the first page with „i na první straně“', headerFooter(m, { ...V, pg: 1 })?.header.right, '1.');
  eq('only spaces = no template', hasHeaderFooter({ ...project().meta, hdrL: '   ' }), false);
}

// ---- intro pages
{
  eq('pages split at „===“, empty ones left out', introPages('Motto\n\n===\n\n===\nPostavy:\n  Jana\n=====\n'), ['Motto', 'Postavy:\n  Jana']);
  eq('no intro', introPages(''), []);
  eq('CRLF line ends', introPages('A\r\n===\r\nB'), ['A', 'B']);
  const pages = ['Motto', 'Řádek\n===\nnení zlom'];
  const joined = joinIntro(pages);
  eq('joined and split again: a „===“ line inside a page stays in the page', introPages(joined).map((p) => p.trim()), ['Motto', 'Řádek\n ===\nnení zlom']);
  eq('empty pages are not stored', joinIntro(['', '  ', 'A']), 'A');
  const sheets = introLayout('>MOTTO<\nText', 'a4');
  eq('a centred line', sheets[0][0], { text: 'MOTTO', center: true });
  eq('a normal line', sheets[0][1], { text: 'Text', center: false });
  const long = Array.from({ length: 70 }, (_, i) => `Řádek ${i + 1}`).join('\n');
  const over = introLayout(`${long}\n===\nDruhá`, 'letter');
  eq('a page longer than a sheet goes on over the next sheet (nothing cut off)', [over.length, over[0].length, over[1].length, over[2][0].text], [3, linesPerPage('letter'), 70 - linesPerPage('letter'), 'Druhá']);
  const wide = introLayout('slovo '.repeat(30).trim(), 'a4');
  eq('a long line is wrapped at the action’s width', wide[0].length > 1 && wide[0].every((l) => l.text.length <= 60), true);
  eq('an empty line keeps its place', introLayout('A\n\nB', 'a4')[0].map((l) => l.text), ['A', '', 'B']);
}

// ---- the step of Zpět / Znovu
{
  const p = project();
  (p.meta as unknown as Record<string, string>).pid = 'x1'; // a field another feature added (D-163)
  eq('nothing changed: no step', metaStep(p, { title: 'Jméno', subtitle: '' }), null);
  const s = metaStep(p, { title: 'Nové', subtitle: 'Podtitul', hdrR: '{{pg}}.', intro: '' }, 'letter')!;
  eq('only the changed fields', [s.from, s.to, s.size], [{ title: 'Jméno', subtitle: '', hdrR: '' }, { title: 'Nové', subtitle: 'Podtitul', hdrR: '{{pg}}.' }, { from: 'a4', to: 'letter' }]);
  eq('applied', applyMetaStep(p, s, 'redo'), 'applied');
  eq('the values and the page size', [p.meta.title, p.meta.subtitle, p.meta.hdrR, p.pageSize], ['Nové', 'Podtitul', '{{pg}}.', 'letter']);
  eq('an unknown field of meta is kept', (p.meta as unknown as Record<string, string>).pid, 'x1');
  eq('undone', [applyMetaStep(p, s, 'undo'), p.meta.title, 'subtitle' in p.meta, 'hdrR' in p.meta, p.pageSize], ['applied', 'Jméno', false, false, 'a4']);
  eq('a base field stays a field (empty, not removed)', (() => {
    const q = project();
    const t = metaStep(q, { author: 'A' })!;
    applyMetaStep(q, t, 'redo');
    applyMetaStep(q, t, 'undo');
    return 'author' in q.meta && q.meta.author === '';
  })(), true);
  eq('redone', [applyMetaStep(p, s, 'redo'), p.meta.title], ['applied', 'Nové']);
  // A collaborator changed one of the step's fields meanwhile: the whole step is skipped (D-140).
  p.meta = { ...p.meta, subtitle: 'Od kolegy' };
  eq('undo skipped, nothing changes', [applyMetaStep(p, s, 'undo'), p.meta.title, p.meta.subtitle], ['skipped', 'Nové', 'Od kolegy']);
  const q = project();
  const t = metaStep(q, { ftrC: 'x' })!;
  applyMetaStep(q, t, 'redo');
  q.meta = { ...q.meta, author: 'Kolega' }; // another field: no conflict
  eq('a collaborator’s other field: undo applies and keeps it', [applyMetaStep(q, t, 'undo'), q.meta.author, 'ftrC' in q.meta], ['applied', 'Kolega', false]);
  const r = project();
  const u = metaStep(r, {}, 'letter')!;
  r.pageSize = 'letter';
  eq('a page size changed meanwhile: skipped', applyMetaStep(r, u, 'redo'), 'skipped');
}

// ---- the file: nothing lost after a restart; old files open unchanged
{
  const p = project();
  Object.assign(p.meta, { subtitle: 'S', contactR: 'R', intro: 'A\n===\nB', hdrL: '{{title}}', hdrC: 'c', hdrR: '{{pg}}.', ftrL: 'l', ftrC: '{{date}}', ftrR: 'r', hfFirst: '1' });
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('saved and opened again: every field', back.meta, p.meta);
  const old = normalizeProject(JSON.parse(JSON.stringify(project())));
  eq('a file without the fields: none added', ['subtitle', 'intro', 'hdrL', 'hfFirst'].map((f) => f in old.meta), [false, false, false, false]);
  eq('the new fields read as empty', metaField(old.meta, 'intro'), '');
  const bad = normalizeProject({ ...JSON.parse(JSON.stringify(project())), meta: { title: 'T', hdrL: 5, intro: { x: 1 } } });
  eq('not text: not kept', ['hdrL' in bad.meta, 'intro' in bad.meta], [false, false]);
}

// ---- shared document and merges
{
  const p = project();
  Object.assign(p.meta, { subtitle: 'S', hdrR: '{{pg}}.', intro: 'Motto' });
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the fields reach a collaborator', [b.read(project()).meta.subtitle, b.read(project()).meta.hdrR, b.read(project()).meta.intro], ['S', '{{pg}}.', 'Motto']);
  const q = clone(b.read(project()));
  delete q.meta.subtitle;
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('a cleared field arrives as cleared', 'subtitle' in a.read(project()).meta, false);

  const base = project();
  base.meta.intro = 'Motto\n===\nPostavy';
  const local = clone(base);
  const remote = clone(base);
  local.meta.intro = 'Motto od Jany\n===\nPostavy';
  remote.meta.intro = 'Motto\n===\nPostavy a místa';
  remote.meta.hdrR = '{{pg}}.';
  local.meta.subtitle = 'S';
  const m = merge3(base, local, remote);
  eq('different fields and different parts of the intro: all kept', [m.project.meta.intro, m.project.meta.hdrR, m.project.meta.subtitle], ['Motto od Jany\n===\nPostavy a místa', '{{pg}}.', 'S']);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.meta.hdrL = 'A';
  r2.meta.hdrL = 'B';
  const m2 = merge3(base, l2, r2);
  eq('the same template changed on both sides: a conflict record, nothing lost', [m2.project.meta.hdrL, m2.report.found.some((c) => c.place?.field === 'hdrL' && c.other === 'B')], ['A', true]);
  // The same intro line changed on both sides: both versions kept in the text, never printed with the markers (D-063).
  const l3 = clone(base);
  const r3 = clone(base);
  l3.meta.intro = 'Motto podle Petra\n===\nPostavy';
  r3.meta.intro = 'Motto podle Jany\n===\nPostavy';
  const m3 = merge3(base, l3, r3);
  const merged = m3.project.meta.intro ?? '';
  const clean = withoutMarkers(m3.project).meta.intro ?? '';
  eq('a conflict in the intro pages: both versions in the merged text', [merged.includes('Petra'), merged.includes('Jany')], [true, true]);
  eq('…and the copy for printing has no markers, the own version kept', [/⟦/.test(clean), clean.includes('Petra')], [false, true]);
}

// ---- exports
{
  const p = project();
  Object.assign(p.meta, { subtitle: 'Podtitul', contact: 'Vlevo', contactR: 'Vpravo', draftDate: 'Verze 3' });
  const f = toFountain(p.meta, p.blocks);
  eq('Fountain: the subtitle as the title’s second line', /Title:\n {4}Jméno\n {4}Podtitul/.test(f), true);
  eq('Fountain: both contacts in its one contact block', /Contact:\n {4}Vlevo\n {4}Vpravo/.test(f), true);
  eq('Fountain read back: the title keeps both lines', parseFountain(f).meta.title, 'Jméno\nPodtitul');
  eq('a title page with only a subtitle or a right contact', [hasTitlePage({ ...newProject().meta, subtitle: 'S' }), hasTitlePage({ ...newProject().meta, contactR: 'R' })], [true, true]);
  const x = toFdx(p.meta, p.blocks).split(FDX_TABS).join('').replace(/ FirstIndent="0\.00" [^>]*(?= Type="General">)/g, ''); // the tab stops and indents of every paragraph aside
  eq('FDX: the subtitle centred under the title', /Alignment="Center" Type="General"><Text>Jméno<\/Text><\/Paragraph>\n\s*<Paragraph Alignment="Center" Type="General"><Text><\/Text><\/Paragraph>\n\s*<Paragraph Alignment="Center" Type="General"><Text>Podtitul</.test(x), true);
  eq('FDX: the right contact right-aligned', x.includes('<Paragraph Alignment="Right" Type="General"><Text>Vpravo</Text>'), true);
  eq('FDX: the right contact above the date, as in the PDF', x.indexOf('>Vpravo<') < x.indexOf('>Verze 3<') && x.indexOf('>Verze 3<') > 0, true);
  const t = scriptText({ meta: p.meta, blocks: p.blocks, size: 'a4', labels: new Map() }, { titlePage: true, sceneNumbers: false, paginated: false, range: null }).split('\r\n');
  eq('plain text: the subtitle centred, the right contact right-aligned', [t.some((l) => l.trim() === 'Podtitul' && l.startsWith(' ')), t.some((l) => /^ {20,}Vpravo$/.test(l))], [true, true]);
}

// ---- the export dialog's option (#335, D-162): intro pages on by default, a stored value kept
eq('export options: intro pages on by default', DEFAULT_EXPORT.intro, true);
eq('export options: a stored „off“ kept, a wrong value = the default', [cleanExportOptions({ intro: false }).intro, cleanExportOptions({ intro: 'x' }).intro], [false, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
