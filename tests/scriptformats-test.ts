// Format templates of the script (#356, D-178): the table (a film = the layout the editor always had, every
// template covers every element type), the template of a project (a film by its paper, a stored one, a stray
// value), the file (validation, nothing lost after a restart, older files unchanged), the step of Zpět / Znovu
// (a film sets its paper, a collaborator's change meanwhile is never overwritten), the pagination, the runtime
// (of the film's pages), the CSS from the same table, the plain text and the FDX element settings.
import {
  applyFormatStep,
  defaultFormat,
  elementStyle,
  FILM_STYLE,
  FORMATS,
  formatCss,
  formatOf,
  formatSpec,
  formatStep,
} from '../src/scriptformats';
import { GEOMETRY, geometryOf, lineWidth, pageRules, paginate, runtimeMinutes, SPACE_BEFORE, spaceBefore, STANDARD_RULES } from '../src/paginate';
import { cleanPageLayout, ELEMENT_ORDER, emptyMeta, normalizeProject, STORED_FORMATS, type Block, type ElementType, type PageSize, type Project } from '../src/types';
import { scriptText } from '../src/scripttext';
import { importNote, parseFdx, toFdx } from '../src/fdx';
import { importedProject, parseImport } from '../src/scriptimport';
import { sceneEighths } from '../src/schedule';
import { checkScript } from '../src/scriptcheck';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readStyle, ROOT } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const ALL: ElementType[] = [...ELEMENT_ORDER, 'image'];
type P = Pick<Project, 'pageLayout' | 'pageSize'>;
const proj = (pageSize: PageSize, pageLayout?: unknown): P => ({ pageSize, ...(pageLayout ? { pageLayout: pageLayout as Project['pageLayout'] } : {}) });

// ---- the table
{
  // The film is exactly the layout before the templates (paginate.ts GEOMETRY / SPACE_BEFORE as they were).
  eq('film: cue 2.2/3.8, parenthetical 1.6/2.4, dialogue 1.0/3.5', [GEOMETRY.character, GEOMETRY.parenthetical, GEOMETRY.dialogue], [
    { indent: 2.2, width: 3.8 },
    { indent: 1.6, width: 2.4 },
    { indent: 1, width: 3.5 },
  ]);
  eq('film: full width for the rest', ALL.filter((t) => !['character', 'parenthetical', 'dialogue'].includes(t)).every((t) => GEOMETRY[t].indent === 0 && GEOMETRY[t].width === 6), true);
  eq('film: no blank line before a parenthetical or dialogue, one before the rest', ALL.map((t) => SPACE_BEFORE[t]), ALL.map((t) => (t === 'parenthetical' || t === 'dialogue' ? 0 : 1)));
  eq('film: heading bold capitals, transition right, act centred underlined', [FILM_STYLE.scene.bold && FILM_STYLE.scene.caps, FILM_STYLE.transition.align, FILM_STYLE.act.align, FILM_STYLE.act.underline], [true, 'right', 'center', true]);
  eq('the four templates, films first', FORMATS.map((f) => f.id), ['us', 'eu', 'play', 'playcz']);
  eq('films set their paper, plays keep it', FORMATS.map((f) => f.paper ?? null), ['letter', 'a4', null, null]);
  eq('every stored template has a row', STORED_FORMATS.every((id) => FORMATS.some((f) => f.id === id)), true);
  for (const f of FORMATS) {
    const bad = ALL.filter((t) => {
      const e = f.el[t];
      return !e || e.indent < 0 || e.width <= 0 || e.indent + e.width > 6 + 1e-9 || !Number.isInteger(e.space) || e.space < 0;
    });
    eq(`${f.id}: every element type inside the 6" column`, bad, []);
    eq(`${f.id}: a working note and an image look as in a film`, [f.el.note, f.el.image], [FILM_STYLE.note, FILM_STYLE.image]);
    eq(`${f.id}: has a name and a hint`, !!f.name && !!f.hint, true);
  }
  const play = formatSpec('play').el;
  eq('play (international): cue centred over the whole width, speech full width, directions indented italic', [play.character.align, play.character.width, play.dialogue.indent, play.dialogue.width, play.action.indent > 0, play.action.italic], ['center', 6, 0, 6, true, true]);
  const cz = formatSpec('playcz').el;
  eq('play (Czech manuscript): cue left in capitals, speech indented under it, parentheticals italic', [cz.character.align, cz.character.indent, cz.character.caps, cz.dialogue.indent > 0, cz.parenthetical.italic], ['left', 0, true, true, true]);
  eq('an unknown id = the first template', formatSpec('x' as never).id, 'us');
  eq('elementStyle without a template = the film', elementStyle('character'), FILM_STYLE.character);
}

// ---- the template of a project, the file
{
  eq('no layout: a film by the paper', [formatOf(proj('a4')), formatOf(proj('letter'))], ['eu', 'us']);
  eq('a stored template', formatOf(proj('a4', { top: 1, bottom: 1, lpi: 6, format: 'play' })), 'play');
  eq('a stray value: a film (validation)', formatOf(proj('letter', { top: 1, bottom: 1, lpi: 6, format: 'film' })), 'us');
  eq('the default: the film of the paper', [defaultFormat({ pageSize: 'a4' }), defaultFormat({ pageSize: 'letter' })], ['eu', 'us']);
  eq('validation: a template alone is kept', cleanPageLayout({ format: 'playcz' }), { top: 1, bottom: 1, lpi: 6, format: 'playcz' });
  eq('validation: an unknown template dropped (nothing else = no layout)', cleanPageLayout({ top: 1, bottom: 1, lpi: 6, format: 'musical' }), undefined);
  eq('validation: with a target both kept', cleanPageLayout({ top: 1, bottom: 1, lpi: 6, target: 90, format: 'play' }), { top: 1, bottom: 1, lpi: 6, target: 90, format: 'play' });
  const raw = { version: 1, meta: { title: 'T' }, blocks: [{ id: 'a', type: 'action', text: 'x' }], pageSize: 'a4', pageLayout: { top: 1, bottom: 1, lpi: 6, format: 'play' } };
  const p = normalizeProject(JSON.parse(JSON.stringify(raw)));
  eq('a saved template survives a restart (file → project)', p.pageLayout?.format, 'play');
  eq('… and again after saving it (project → JSON → project)', normalizeProject(JSON.parse(JSON.stringify(p))).pageLayout?.format, 'play');
  const old = normalizeProject({ version: 1, meta: { title: 'T' }, blocks: [{ id: 'a', type: 'action', text: 'x' }], pageSize: 'a4' });
  eq('an older file: no layout written on opening, a film (D-020)', [old.pageLayout, formatOf(old)], [undefined, 'eu']);
  eq('rules carry the template', [pageRules(proj('a4', { format: 'play' })).format, 'format' in pageRules(proj('a4'))], ['play', false]);
}

// ---- the step (Zpět / Znovu)
{
  const p = proj('a4') as P;
  eq('the same film = no step', formatStep(p, 'eu'), null);
  const us = formatStep(p, 'us')!;
  eq('Film US from an A4 film: the paper only', us, { format: { from: undefined, to: undefined }, size: { from: 'a4', to: 'letter' } });
  eq('redo applies it', [applyFormatStep(p, us, 'redo'), p.pageSize, p.pageLayout], ['applied', 'letter', undefined]);
  eq('undo returns the paper', [applyFormatStep(p, us, 'undo'), p.pageSize], ['applied', 'a4']);
  const play = formatStep(p, 'play')!;
  eq('a play keeps the paper', play, { format: { from: undefined, to: 'play' } });
  applyFormatStep(p, play, 'redo');
  eq('… stored in the layout', [p.pageLayout?.format, formatOf(p)], ['play', 'play']);
  // A target set meanwhile stays (the step changes only its fields).
  p.pageLayout = { ...p.pageLayout!, target: 80 };
  const back = formatStep(p, 'us')!;
  eq('from a play to Film US: template and paper in one step', back, { format: { from: 'play', to: undefined }, size: { from: 'a4', to: 'letter' } });
  applyFormatStep(p, back, 'redo');
  eq('… the target stays', [p.pageLayout?.target, p.pageLayout?.format, p.pageSize], [80, undefined, 'letter']);
  // A collaborator changes the paper meanwhile: undo is skipped, nothing changes.
  p.pageSize = 'a4';
  eq('changed meanwhile by a collaborator: skipped', [applyFormatStep(p, back, 'undo'), p.pageSize, formatOf(p)], ['skipped', 'a4', 'eu']);
  const q = proj('a4', { format: 'play' }) as P;
  const s2 = formatStep(q, 'playcz')!;
  applyFormatStep(q, s2, 'redo');
  q.pageLayout = { ...q.pageLayout!, format: 'play' };
  eq('the template changed meanwhile: skipped', [applyFormatStep(q, s2, 'undo'), q.pageLayout?.format], ['skipped', 'play']);
  const r = proj('letter', { format: 'playcz' }) as P;
  const s3 = formatStep(r, defaultFormat(r))!;
  applyFormatStep(r, s3, 'redo');
  eq('„Obnovit výchozí šablonu“: the film of the paper, no layout left', [formatOf(r), r.pageLayout, r.pageSize], ['us', undefined, 'letter']);
}

// ---- pagination
{
  const play = { ...STANDARD_RULES, format: 'play' as const };
  const cz = { ...STANDARD_RULES, format: 'playcz' as const };
  eq('line widths (film / play / Czech): dialogue', [lineWidth('dialogue'), lineWidth('dialogue', play), lineWidth('dialogue', cz)], [35, 60, 50]);
  eq('line widths: stage directions', [lineWidth('action'), lineWidth('action', play), lineWidth('action', cz)], [60, 40, 50]);
  eq('the Modern preset widens the full-width speech of a play', lineWidth('dialogue', { ...play, width: 61 }), 61);
  eq('the geometry and blank lines through the rules', [geometryOf('character', play), spaceBefore('dialogue', play), spaceBefore('character', play)], [{ indent: 0, width: 6 }, 0, 1]);
  // The blank lines before an element come from the template: two before a play's scene.
  const two: Block[] = [
    { id: 'a0', type: 'action', text: 'Ticho.' },
    { id: 's0', type: 'scene', text: '2. OBRAZ' },
    { id: 'a2', type: 'action', text: 'Ráno.' },
  ];
  eq('a scene of a play starts after two blank lines, of a film after one', [paginate(two, 'a4', undefined, play).blockLine?.[1], paginate(two, 'a4').blockLine?.[1]], [3, 2]);
  const speech = 'Toto je věta. '.repeat(500).trim();
  const blocks: Block[] = [
    { id: 's', type: 'scene', text: 'INT. POKOJ - DEN' },
    { id: 'c', type: 'character', text: 'PETR' },
    { id: 'd', type: 'dialogue', text: speech },
    { id: 'a', type: 'action', text: 'Odejde. '.repeat(60).trim() },
  ];
  const film = paginate(blocks, 'a4');
  const pl = paginate(blocks, 'a4', undefined, play);
  eq('a long speech takes fewer pages over the whole width of a play', pl.pageCount < film.pageCount, true);
  eq('… and still breaks with (MORE) / (CONT\'D)', [...pl.splits.values()].flat().some((s) => s.more && !!s.contd), true);
  eq('the runtime is of the film\'s pages', runtimeMinutes(blocks, 'a4', pl, undefined, play), runtimeMinutes(blocks, 'a4', film));
  const scene = { start: 0, end: blocks.length };
  eq('the eighths follow the template\'s pages', sceneEighths(blocks, scene, 'a4', undefined, play) < sceneEighths(blocks, scene, 'a4'), true);
}

// ---- CSS from the table
{
  const css = formatCss();
  eq('a rule set for every stored template', STORED_FORMATS.every((id) => css.includes(`[data-format='${id}'] .el[data-type='dialogue']`)), true);
  eq('films need none (paper.css draws them)', /data-format='(us|eu)'/.test(css), false);
  eq('play: the speech over the full width (the width preset)', css.includes(`[data-format='play'] .el[data-type='dialogue']:not([data-dual]) { --indent: 0in; --w: var(--full-w, 6in); --sb: 0; text-align: left; }`), true);
  eq('play: stage directions 2in, 4in, italic', [css.includes(`[data-format='play'] .el[data-type='action']:not([data-dual]) { --indent: 2in; --w: 4in; --sb: 1; text-align: left; }`), /\[data-format='play'\] \.el\[data-type='action'\] \{[^}]*font-style: italic/.test(css)], [true, true]);
  eq('Czech: the cue at the margin, the repeated cue there too', [css.includes(`[data-format='playcz'] .el[data-type='character']:not([data-dual]) { --indent: 0in;`), css.includes(`[data-format='playcz'] { --cue-x: 1.5in; --cue-w: var(--full-w, 6in); --cue-align: left; --cue-tint: 6in; }`)], [true, true]);
  eq('play: the repeated cue centred', css.includes(`[data-format='play'] { --cue-x: 1.5in; --cue-w: var(--full-w, 6in); --cue-align: center;`), true);
  // Geometry only off a dual dialogue (its columns keep theirs, D-170); the look everywhere.
  eq('the geometry and the alignment never on a dual dialogue (D-170)', css.split('\n').filter((l) => (l.includes('--indent') || l.includes('text-align')) && !l.includes(':not([data-dual])')), []);
  eq('the other scenes of Sides stay crossed out, after the template\'s own decoration', STORED_FORMATS.every((id) => {
    const at = css.indexOf(`[data-format='${id}'] .sides-cut .el { text-decoration: line-through; }`);
    return at > css.lastIndexOf(`[data-format='${id}'] .el[data-type=`);
  }), true);
  // An underlined element starting a page: its page number floats (an underline does not reach a float), only there.
  const floats = [...css.matchAll(/\[data-format='(\w+)'\] \.el\[data-type='(\w+)'\]\[data-break\]::before \{ float: left; \}/g)].map((m) => `${m[1]} ${m[2]}`).sort();
  const underlined = STORED_FORMATS.flatMap((id) => (Object.keys(formatSpec(id).el) as ElementType[]).filter((t) => formatSpec(id).el[t].underline).map((t) => `${id} ${t}`)).sort();
  eq('the page number floats on exactly the underlined elements of a template', [floats, floats.length > 0], [underlined, true]);
  eq('the film act (underlined in paper.css) too', /\.script \.el\[data-type='act'\]\[data-break\]::before \{\s*float: left;/.test(readStyle('paper.css')), true);
  // The CSS geometry is the table's, for every element the template lays out.
  for (const id of STORED_FORMATS) {
    for (const t of ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'general', 'act'] as ElementType[]) {
      const m = new RegExp(`\\[data-format='${id}'\\] \\.el\\[data-type='${t}'\\]:not\\(\\[data-dual\\]\\) \\{ --indent: ([\\d.]+)in; --w: ([^;]+); --sb: (\\d+); text-align: (\\w+); \\}`).exec(css);
      const e = formatSpec(id).el[t];
      const w = m?.[2] === 'var(--full-w, 6in)' ? 6 : parseFloat(m?.[2] ?? 'NaN');
      eq(`${id} ${t}: CSS = table`, m ? [Number(m[1]), w, Number(m[3]), m[4]] : null, [e.indent, e.width, e.space, e.align]);
    }
  }
}

// ---- plain text and FDX
{
  const blocks: Block[] = [
    { id: 's1', type: 'scene', text: 'int. pokoj - den' },
    { id: 'a1', type: 'action', text: 'Petr vejde.' },
    { id: 'c1', type: 'character', text: 'Petr' },
    { id: 'd1', type: 'dialogue', text: 'Dobrý den.' },
  ];
  const txt = (format?: 'play' | 'playcz') =>
    scriptText({ meta: emptyMeta(), blocks, size: 'a4', labels: new Map(), rules: format ? { ...STANDARD_RULES, format } : undefined }, { titlePage: false, sceneNumbers: false, paginated: false, range: null }).split('\r\n');
  const film = txt();
  eq('text, film: as before (cue 22 in, dialogue 10 in)', [film[0], film[4], film[5]], ['INT. POKOJ - DEN', ' '.repeat(22) + 'PETR', ' '.repeat(10) + 'Dobrý den.']);
  const play = txt('play');
  eq('text, play: heading and cue centred, directions 20 in, speech at the margin', [play[0], play[2], play[4], play[5]], [' '.repeat(22) + 'INT. POKOJ - DEN', ' '.repeat(20) + 'Petr vejde.', ' '.repeat(28) + 'PETR', 'Dobrý den.']);
  const cz = txt('playcz');
  eq('text, Czech: cue at the margin, speech 10 in', [cz[4], cz[5]], ['PETR', ' '.repeat(10) + 'Dobrý den.']);

  const settings = (fdx: string, name: string) => new RegExp(`<ElementSettings Type="${name}">(.*?)</ElementSettings>`).exec(fdx)?.[1] ?? '';
  const filmFdx = toFdx(emptyMeta(), blocks);
  eq('FDX, film: element settings as before', [/Style="AllCaps"/.test(settings(filmFdx, 'Character')), /LeftIndent="3.70"/.test(settings(filmFdx, 'Character'))], [true, true]);
  const playFdx = toFdx(emptyMeta(), blocks, undefined, undefined, undefined, 'play');
  eq('FDX, play: the cue centred over the whole width', [/Alignment="Center"/.test(settings(playFdx, 'Character')), /LeftIndent="1.50" RightIndent="7.50"/.test(settings(playFdx, 'Character'))], [true, true]);
  eq('FDX, play: stage directions italic, indented', [/Style="Italic"/.test(settings(playFdx, 'Action')), /LeftIndent="3.50"/.test(settings(playFdx, 'Action'))], [true, true]);
  eq('FDX: the text of the script is the same', filmFdx.replace(/<ElementSettings[\s\S]*?<\/ElementSettings>/g, ''), playFdx.replace(/<ElementSettings[\s\S]*?<\/ElementSettings>/g, ''));
  // Import (#356): a template only when the element settings are exactly it; clearly not a film = a notice, no guess.
  const back = (fdx: string) => { const r = parseFdx(fdx); return [r.format ?? null, !!r.otherLayout]; };
  eq('FDX import: film and both stage templates back as exported', [back(filmFdx), back(playFdx), back(toFdx(emptyMeta(), blocks, undefined, undefined, undefined, 'playcz'))], [[null, false], ['play', false], ['playcz', false]]);
  eq('FDX import: no element settings = a film', back(filmFdx.replace(/<ElementSettings[\s\S]*?<\/ElementSettings>/g, '')), [null, false]);
  const shifted = playFdx.replace(/(<ElementSettings Type="Dialogue">[^]*?LeftIndent=")1\.50"/, '$11.60"');
  eq('FDX import: almost a play (dialogue 0.1" off) = no template, only the notice', back(shifted), [null, true]);
  eq('FDX import: a play with narrower dialogue = no template, only the notice', back(playFdx.replace(/(<ElementSettings Type="Dialogue">[^]*?RightIndent=")7\.50"/, '$17.40"')), [null, true]);
  eq('FDX import: a play with its cue left (indents the same) = no template', back(playFdx.replace(/(<ElementSettings Type="Character">[^]*?Alignment=")Center"/, '$1Left"')), [null, true]);
  eq('FDX import: film dialogue 5" wide alone = not a film', back(filmFdx.replace(/(<ElementSettings Type="Dialogue">[^]*?RightIndent=")6\.00"/, '$17.50"')), [null, true]);
  eq('FDX import: a centred cue alone = not a film', back(filmFdx.replace(/(<ElementSettings Type="Character">[^]*?Alignment=")Left"/, '$1Center"')), [null, true]);
  eq('FDX import: a cue at the margin alone = not a film', back(filmFdx.replace(/(<ElementSettings Type="Character">[^]*?LeftIndent=")3\.70"/, '$11.50"')), [null, true]);
  eq('FDX import: Final Draft\'s film settings = a film', back(filmFdx.replace(/(<ElementSettings Type="Character">[^]*?LeftIndent=")3\.70"/, '$13.50"')), [null, false]);
  const note = (fdx: string) => importNote(parseFdx(fdx)) ?? '';
  eq('FDX import notice: the template found, or where to choose one', [/šablona formátu Divadelní hra \(mezinárodní\)/.test(note(playFdx)), /neodpovídá filmu/.test(note(shifted)), note(filmFdx)], [true, true, '']);
  const imp = await parseImport({ name: 'hra.fdx', bytes: new TextEncoder().encode(playFdx) });
  eq('FDX import: the new project has the template, A4 and standard margins', [imp.template, cleanPageLayout(importedProject(imp, undefined, 'T').pageLayout)?.format, importedProject(imp, undefined, 'T').pageSize], ['play', 'play', 'a4']);
  const filmImp = await parseImport({ name: 'film.fdx', bytes: new TextEncoder().encode(filmFdx) });
  eq('FDX import: a film project has no layout of its own', [filmImp.template, importedProject(filmImp, undefined, 'T').pageLayout], [undefined, undefined]);
}

// ---- Kontrola scénáře: a stage play's scenes have no INT./EXT. and no time of day
{
  const mk = (format?: string) =>
    normalizeProject({ version: 1, meta: { title: 'T' }, pageSize: 'a4', ...(format ? { pageLayout: { format } } : {}), blocks: [{ id: 's', type: 'scene', text: '1. OBRAZ' }, { id: 'a', type: 'action', text: 'Pokoj.' }] });
  const kinds = (p: Project) => checkScript(p).findings.map((f) => f.kind).filter((k) => k === 'heading-prefix' || k === 'heading-time');
  eq('film: „1. OBRAZ“ lacks INT./EXT. and a time of day', kinds(mk()).sort(), ['heading-prefix', 'heading-time']);
  eq('both stage plays: no such findings', [kinds(mk('play')), kinds(mk('playcz'))], [[], []]);
}

// ---- the bundled script font (Courier Prime, SIL OFL 1.1)
{
  const css = readStyle('fonts.css');
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]).filter((b) => b.includes("'Courier Prime'"));
  const style = (b: string) => `${/font-weight:\s*(\d+)/.exec(b)?.[1]} ${/font-style:\s*(\w+)/.exec(b)?.[1]}`;
  eq('regular, bold, italic, bold italic – Latin and Latin Extended each', [...new Set(faces.map(style))].sort(), ['400 italic', '400 normal', '700 italic', '700 normal']);
  eq('8 faces, all bundled (no system font, no network)', [faces.length, faces.every((b) => /src:\s*url\('\/fonts\/CourierPrime-[\w-]+\.woff2'\) format\('woff2'\);/.test(b))], [8, true]);
  const files = faces.map((b) => /url\('\/fonts\/([^']+)'\)/.exec(b)?.[1] ?? '');
  eq('every file is in public/fonts and is a WOFF2', files.filter((f) => !existsSync(join(ROOT, 'public', 'fonts', f)) || readFileSync(join(ROOT, 'public', 'fonts', f)).subarray(0, 4).toString('latin1') !== 'wOF2'), []);
  eq('the licence is bundled with it', /SIL Open Font License, Version 1\.1/.test(readFileSync(join(ROOT, 'public', 'fonts', 'OFL-CourierPrime.txt'), 'utf8')), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
