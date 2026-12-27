// Design tokens and stylesheet rules of the redesign (issue #81): WCAG contrast of the token pairs in
// both themes (text AA 4.5:1, control boundaries and focus 3:1 – WCAG 1.4.11), the two dark blocks
// identical, colours only through tokens, no CSS the build targets (Chrome 105 / Safari 15) lack,
// and the style index imports every part exactly once.
import { between, contrast, declMap, readProjectFile, readStyle, resolve, rules, stripComments, styleFiles } from './css-util';
import { readdirSync } from 'node:fs';
import { HL_IN } from '../src/highlights';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const tokens = readStyle('tokens.css');

// ---- the index imports every part once, in a fixed place
{
  const index = readProjectFile('src/styles.css');
  const imported = [...index.matchAll(/@import '\.\/styles\/([\w-]+\.css)';/g)].map((m) => m[1]);
  eq('every stylesheet part is imported', [...imported].sort(), styleFiles());
  eq('no part imported twice', imported.length, new Set(imported).size);
  eq('tokens come right after the fonts', imported.slice(0, 2), ['fonts.css', 'tokens.css']);
  eq('the index holds nothing but imports', stripComments(index).replace(/@import[^;]+;/g, '').trim(), '');
}

// ---- the two dark blocks are the same
const lightRoot = rules(tokens).find((r) => r.path.length === 1 && r.path[0] === ':root');
if (!lightRoot) throw new Error(':root not found');
const light = declMap(lightRoot.body);
const darkSys = rules(between(tokens, 'DARK-BEGIN (system)', 'DARK-END (system)')).find((r) => r.path[r.path.length - 1] === ":root:not([data-theme='light'])");
const darkExp = rules(between(tokens, 'DARK-BEGIN (explicit)', 'DARK-END (explicit)')).find((r) => r.path[0] === ":root[data-theme='dark']");
eq('system dark block is inside prefers-color-scheme: dark', darkSys?.path[0], '@media (prefers-color-scheme: dark)');
eq('system and explicit dark blocks are identical', darkSys && darkExp ? [...declMap(darkSys.body)] : null, darkExp ? [...declMap(darkExp.body)] : 'missing');
const dark = new Map([...light, ...declMap(darkSys?.body ?? '')]);
for (const [k] of declMap(darkSys?.body ?? '')) if (!light.has(k) && k !== 'color-scheme') eq(`dark token ${k} also has a light value`, false, true);

// ---- contrast (both themes)
const pairs: [string, string, number][] = [
  ...['--bg-panel', '--bg-app', '--bg-elevated', '--bg-hover', '--bg-active', '--bg-input'].map((b) => ['--text-1', b, 4.5] as [string, string, number]),
  ...['--bg-panel', '--bg-app', '--bg-elevated', '--bg-hover', '--bg-input'].map((b) => ['--text-2', b, 4.5] as [string, string, number]),
  ...['--bg-panel', '--bg-app', '--bg-elevated', '--bg-hover', '--bg-active'].map((b) => ['--text-3', b, 4.5] as [string, string, number]),
  ['--accent-ink', '--accent', 4.5],
  ['--accent-ink', '--accent-hover', 4.5],
  ['--accent-ink', '--accent-active', 4.5],
  ['--accent-text', '--accent-weak', 4.5],
  ['--accent-text', '--bg-panel', 4.5],
  ['--danger', '--bg-panel', 4.5],
  ['--danger', '--bg-app', 4.5],
  ['--danger', '--conflict-weak', 4.5],
  ['--success', '--bg-panel', 4.5],
  ['--warning', '--bg-panel', 4.5],
  ['--on-solid', '--danger-solid', 4.5],
  ['--on-solid', '--warning-solid', 4.5],
  ['--conflict-ink', '--conflict-weak', 4.5],
  // Hub recovery cards (#67): text, error text and the badge on the amber notice background
  ['--notice-ink', '--notice-weak', 4.5],
  ['--danger', '--notice-weak', 4.5],
  ['--notice-ink', '--bg-app', 4.5],
  ['--notice', '--notice-weak', 3],
  ['--focus-ring', '--notice-weak', 3],
  // WCAG 1.4.11: field boundaries, the pressed-toggle outline and the focus ring
  ['--border-ctl', '--bg-panel', 3],
  ['--border-ctl', '--bg-app', 3],
  ['--border-ctl', '--bg-input', 3],
  ['--accent-text', '--accent-weak', 3], // outline of a pressed toggle
  ['--accent-text', '--bg-elevated', 3], // frame of a pressed version in the dialog (#194 part 6)
  ['--border-ctl', '--bg-hover', 3], // frame of an assigned chip (#194)
  ['--text-1', '--accent-weak', 4.5], // the active scene, pressed toggles (#194)
  ['--text-2', '--accent-weak', 4.5],
  ['--text-3', '--accent-weak', 4.5],
  ['--conflict', '--conflict-weak', 3], // frame of a pressed conflict filter (#194)
  ['--conflict', '--bg-panel', 3],
  ['--focus-ring', '--bg-panel', 3],
  ['--focus-ring', '--bg-app', 3],
  ['--focus-ring', '--bg-elevated', 3],
];
for (const [theme, map] of [
  ['light', light],
  ['dark', dark],
] as const) {
  const low: string[] = [];
  for (const [fg, bg, min] of pairs) {
    const r = contrast(resolve(map, fg), resolve(map, bg));
    if (r < min) low.push(`${fg} on ${bg}: ${r.toFixed(2)} < ${min}`);
  }
  eq(`${theme}: all ${pairs.length} token pairs reach their contrast`, low, []);
}
eq('script page: ink on paper >= 7:1', contrast(resolve(light, '--ink'), resolve(light, '--paper')) >= 7, true);

// ---- colours only through tokens
{
  // Files that keep literal colours on purpose: the page, print, the call sheet report and the
  // stripboard (strip colours shared with print). Everything else uses var(--…).
  const allowFiles = new Set(['tokens.css', 'fonts.css', 'paper.css', 'print.css', 'schedulereport.css', 'schedule.css']);
  const literal = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i;
  const found: string[] = [];
  for (const f of styleFiles()) {
    if (allowFiles.has(f)) continue;
    for (const r of rules(readStyle(f))) {
      if (r.path.some((p) => /\.sr-|@media print/.test(p))) continue; // print report rules
      for (const [prop, value] of declMapEntries(r.body)) {
        if (prop.startsWith('--')) continue; // a (component) token definition
        if (literal.test(value)) found.push(`${f}:${r.line} ${r.path[r.path.length - 1]} { ${prop}: ${value} }`);
      }
    }
  }
  eq('no literal colour outside tokens (allowed: paper, print, schedule)', found, []);
}

// ---- a pressed toggle is never a solid accent block (that look belongs to the primary action only)
{
  const solid: string[] = [];
  for (const f of styleFiles())
    for (const r of rules(readStyle(f))) {
      const sel = r.path[r.path.length - 1];
      if (!/aria-pressed='true'/.test(sel)) continue;
      // Exception: the round "main picture" button lies on a photo, where a weak fill would vanish.
      if (sel.includes('.bible-thumb-btn')) continue;
      const bg = declMap(r.body).get('background') ?? declMap(r.body).get('background-color');
      if (bg && /^var\(--accent\)$/.test(bg)) solid.push(`${f}:${r.line} ${sel}`);
    }
  eq('no pressed toggle with the solid accent fill', solid, []);
}

// ---- cascade guards found in G4 (#81): a global rule must not hide a state of a specific one
{
  const layout = rules(readStyle('layout.css'));
  const field = layout.find((r) => /border-color\s*:\s*var\(--border-ctl\)/.test(r.body) && r.path.length === 1);
  const sels = (field?.path[0] ?? '').split(',').map((s) => s.trim());
  eq('the global field border exists', sels.length >= 3, true);
  eq(
    'the global field border leaves .invalid (budget error) and focused fields to their own rules',
    sels.filter((s) => !s.includes(':not(.invalid)') || !s.includes(':not(:focus-visible)')),
    [],
  );
  const budget = rules(readStyle('budget.css')).find((r) => r.path[r.path.length - 1] === '.budget-num.invalid');
  eq('budget: an invalid amount still gets the danger border', budget ? declMap(budget.body).get('border-color') : null, 'var(--danger)');
  const floating = rules(readStyle('sortable.css')).find((r) => r.path[r.path.length - 1] === '.drag-floating');
  eq('a dragged item has its own background (list items are transparent)', /^var\(--bg-/.test(floating ? (declMap(floating.body).get('background') ?? '') : ''), true);
  eq(
    'toolbar buttons react to a press (touch has no hover)',
    layout.some((r) => /#toolbar \.btn[^,{]*:active/.test(r.path[r.path.length - 1]) && /background/.test(r.body)),
    true,
  );
}

// ---- a workspace never goes over the status bar (#583): its height is 100 % of its frame, so a padding or a
// border above or below counts into it (border-box) – also one added only in a narrow window or the split
{
  const surfaces = ['#editor-view', '#board-view', '#beat-view', '#bible-view', '#schedule-view', '#budget-view', '#shots-view', '#research-view', '#translation-view', '#export-view'];
  const roots = ['.bb', '.bible', '.sched', '.budget', '.shots', '.research', '.translation'];
  const all = styleFiles().filter((f) => f !== 'print.css').flatMap((f) => rules(readStyle(f)));
  const padded: string[] = [];
  const wrong: string[] = [];
  for (const sel of [...surfaces, ...roots]) {
    // The last compound of any selector of the rule („.views.split #beat-view“ too).
    const own = all.filter((r) => r.path[r.path.length - 1].split(',').some((s) => s.trim().split(/\s+/).pop() === sel)).map((r) => declMap(r.body));
    if (!own.some((d) => ['padding', 'padding-top', 'padding-bottom', 'border', 'border-top', 'border-bottom'].some((k) => d.has(k) && !/^0(px)?$/.test(d.get(k)!)))) continue;
    padded.push(sel);
    const boxes = own.map((d) => d.get('box-sizing')).filter(Boolean);
    if (!boxes.length || boxes.some((b) => b !== 'border-box')) wrong.push(sel);
  }
  eq('the padded workspaces are found', ['#board-view', '#beat-view', '#export-view', '.translation'].filter((s) => !padded.includes(s)), []);
  eq('a padded or bordered workspace is border-box (never over the status bar)', wrong, []);
}

// ---- nothing the build targets (chrome105 / safari15) would drop
{
  // :has() (Safari 15.4+) and color-mix() (Chrome 111+, Safari 16.2+) were in use before the redesign;
  // their count may only go down. The rest is not used at all.
  const all = styleFiles()
    .map((f) => stripComments(readStyle(f)))
    .join('\n');
  const count = (re: RegExp) => (all.match(re) ?? []).length;
  eq('no oklch / lab / light-dark / @container / @layer / @scope', count(/oklch\(|oklab\(|\blch\(|\blab\(|light-dark\(|@container|@layer|@scope/g), 0);
  eq(':has() not used more than before (4)', count(/:has\(/g) <= 4, true);
  eq('color-mix() not used more than before (4)', count(/color-mix\(/g) <= 4, true);
}

// ---- theme tokens do exist (a typo in var(--…) silently falls back to nothing)
{
  const defined = new Set<string>();
  for (const f of styleFiles()) for (const m of stripComments(readStyle(f)).matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
  // Set from code (element.style.setProperty) – not in any stylesheet.
  for (const name of ['--chip', '--rev-mark', '--rev-paper', '--zoom', '--tail', '--c', '--tag', '--ring', '--kind', '--rev-color', '--tone', '--lane', '--sel', '--beat', '--act', '--strip']) defined.add(name);
  const unknown = new Set<string>();
  for (const f of styleFiles())
    for (const m of stripComments(readStyle(f)).matchAll(/var\((--[\w-]+)(\s*,[^)]*)?\)/g)) {
      if (!defined.has(m[1]) && !m[2]) unknown.add(`${f}: ${m[1]}`);
    }
  eq('every var(--x) without a fallback is defined somewhere', [...unknown], []);
}

// ---- a change of one thing restyles only what shows it, not every paragraph of a long script (#773)
{
  const paper = stripComments(readStyle('paper.css'));
  const layout = stripComments(readStyle('layout.css'));
  const alone = (css: string, name: string) => new RegExp(`@property ${name} \\{\\s*syntax: '\\*';\\s*inherits: false;\\s*\\}`).test(css);
  eq('the rest of the last page and the height of the window are not inherited', [alone(paper, '--tail'), alone(layout, '--app-h')], [true, true]);
  // … and so only the element they are written on may use them.
  const users = (name: string) => styleFiles().flatMap((f) => rules(readStyle(f)).filter((r) => r.body.includes(`var(${name}`)).map((r) => r.path.join(' ')));
  eq('… each used only by the element it is written on', [users('--tail'), users('--app-h')], [['.script'], ['#app']]);
  const main = readProjectFile('src/main.ts');
  eq('… there', [/writeStyle\(\$\('#app'\), '--app-h'/.test(main), /writeStyle\(this\.root, '--tail'/.test(readProjectFile('src/editor.ts'))], [true, true]);
  eq('… the Nástěnka is drawn by the refresh alone, once', [main.split('board.render(').length, main.split('board.update(').length], [1, 2]);
  // A bare ::highlight() is worked out for every element of the page.
  const code = (s: string) => s.replace(/\/\*[^]*?\*\//g, '').replace(/\/\/.*/g, '');
  const sources = (readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => readProjectFile(`src/${f}`));
  const befores = [...styleFiles().map(readStyle), ...sources].flatMap((s) => code(s).split('::highlight(').slice(0, -1));
  const bare = befores.filter((b) => !b.endsWith(HL_IN) && !b.endsWith('${HL_IN}')).map((b) => b.slice(-40));
  eq('a mark in the text is styled only where there is one', [befores.length > 25, bare], [true, []]);
}

// ---- a resolved conflict stays readable: no opacity on the item or anything inside it (#115)
{
  const css = stripComments(readStyle('conflicts.css'));
  const dimmed = rules(css).filter((r) => /\.cf-item/.test(r.path[r.path.length - 1] ?? '') && declMap(r.body).has('opacity'));
  eq('no opacity on conflict items (it lowers the contrast of their buttons)', dimmed.map((r) => r.path.join(' ')), []);
}

// ---- a phone keeps the 44 px lane ruler beside the inspector and the editor too (#136, D-101):
// the last rule setting the ruler width for each canvas state is the phone one.
{
  const all = rules(readStyle('canvas.css')).filter((r) => declMap(r.body).has('--cv-ruler-w'));
  for (const sel of ['.bb', '.views.split .cv', '.bb.has-inspector .cv']) {
    const hits = all
      .filter((r) => (r.path[r.path.length - 1] ?? '').split(',').some((s) => s.replace(/\s+/g, ' ').trim() === sel))
      .sort((a, b) => a.line - b.line);
    const last = hits[hits.length - 1];
    eq(`ruler width of ${sel}: the phone rule comes last`, last ? [last.path[0], declMap(last.body).get('--cv-ruler-w')] : null, ['@media (max-width: 480px)', '44px']);
  }
}

// ---- a lane hidden by the filter is not told by transparency alone (#137); the phone reads lane
// names from the bottom up (#138); the empty card lies over the controls, under the help (#139)
{
  const canvas = rules(readStyle('canvas.css'));
  const one = (list: ReturnType<typeof rules>, sel: string, media?: string) =>
    list.find((r) => r.path[r.path.length - 1] === sel && (media ? r.path[0] === media : r.path.length === 1));
  const dim = declMap(one(canvas, '.cv-rlabel.dim')?.body ?? '');
  eq('hidden lane: no opacity, a muted colour, italics, a dashed stripe', [dim.has('opacity'), dim.get('color'), dim.get('font-style'), dim.get('border-left-style')], [false, 'var(--text-3)', 'italic', 'dashed']);
  const spine = declMap(one(canvas, '.cv-ruler-left .cv-rlabel > strong', '@media (max-width: 480px)')?.body ?? '');
  eq('phone: lane names vertical, read from the bottom up', [spine.get('writing-mode'), spine.get('transform')], ['vertical-rl', 'rotate(180deg)']);
  eq('lane names take taps (the rest of the ruler does not)', [declMap(one(canvas, '.cv-ruler-left .cv-rlabel')?.body ?? '').get('pointer-events'), declMap(one(canvas, '.cv-ruler')?.body ?? '').get('pointer-events')], ['auto', 'none']);
  const bb = rules(readStyle('beatboard-1b.css'));
  const z = (list: ReturnType<typeof rules>, sel: string) => Number(declMap(one(list, sel)?.body ?? '').get('z-index'));
  eq('z order: controls < empty card < help', [z(canvas, '.cv-hud') < z(bb, '.cv-empty'), z(bb, '.cv-empty') < z(bb, '.cv-help')], [true, true]);
  eq('the empty card takes its presses (none reach a covered control)', declMap(one(bb, '.cv-empty')?.body ?? '').get('pointer-events'), 'auto');
  const tip = declMap(one(canvas, '.cv-lane-tip')?.body ?? '');
  eq('the lane bubble: over the empty card, takes no presses', [Number(tip.get('z-index')) > z(bb, '.cv-empty'), tip.get('pointer-events')], [true, 'none']);
  const at = (sel: string) => canvas.findIndex((r) => r.path.length === 1 && r.path[0] === sel);
  eq('the hidden-lane rule comes after the lane label rule (same specificity – its dashed stripe wins)', at('.cv-rlabel.dim') > at('.cv-ruler-left .cv-rlabel'), true);
  eq('act names in the top ruler stay pass-through', declMap(one(canvas, '.cv-ruler-top .cv-rlabel')?.body ?? '').has('pointer-events'), false);
  const index = readProjectFile('src/styles.css');
  eq('beatboard-1b.css is imported after canvas.css (its z-index / pointer-events win)', index.indexOf('beatboard-1b.css') > index.indexOf('canvas.css'), true);
}

// ---- shape and type only through tokens (#194): one radius scale (--r-*), one type scale (--fs-*)
{
  // The page, print and the call sheet keep their own units.
  const allowFiles = new Set(['tokens.css', 'fonts.css', 'paper.css', 'print.css', 'schedulereport.css']);
  // Deliberate exceptions: the initials in the 22 px avatar and the card title of the zoomed-out canvas.
  const allowSel = new Set(['.bible-avatar.small', ".cv[data-lod='1'] .cv-card-title"]);
  const radius = (v: string) => v.split(/\s+/).every((p) => /^var\(--r-[a-z0-9-]+\)$/.test(p) || /^(0|50%|[12]px)$/.test(p)) || /^calc\(var\(--r-[a-z0-9-]+\) [+-] [12]px\)$/.test(v);
  const size = (v: string) => /^var\(--fs-[a-z]+\)( !important)?$/.test(v) || /^(inherit|1em|0\.\d+em|\d+%)$/.test(v) || v.startsWith('max(16px');
  const badR: string[] = [];
  const badF: string[] = [];
  const undef: string[] = [];
  for (const f of styleFiles()) {
    if (allowFiles.has(f)) continue;
    for (const r of rules(readStyle(f))) {
      const sel = r.path[r.path.length - 1];
      if (allowSel.has(sel) || r.path.some((p) => /@media print/.test(p))) continue;
      for (const [prop, value] of declMapEntries(r.body)) {
        if (prop === 'border-radius' && !radius(value)) badR.push(`${f}:${r.line} ${sel} { ${value} }`);
        if (prop === 'font-size' && !size(value)) badF.push(`${f}:${r.line} ${sel} { ${value} }`);
        if (prop === 'font' && /\b\d+(\.\d+)?px\b/.test(value)) badF.push(`${f}:${r.line} ${sel} { font: ${value} }`);
        for (const m of value.matchAll(/var\((--(?:r|fs)-[a-z0-9-]+)\)/g)) if (!light.has(m[1])) undef.push(`${f}:${r.line} ${sel} ${m[1]}`);
      }
    }
  }
  eq('border-radius only from the --r-* scale (or 0, 50 %, a 1–2 px detail)', badR, []);
  eq('font-size only from the --fs-* scale', badF, []);
  eq('every --r-* / --fs-* used is defined', undef, []);
  // The legacy --ui-* aliases are gone (#194): nothing may use them again.
  const legacy = styleFiles().filter((f) => f !== 'tokens.css' && /var\(--ui-/.test(readStyle(f)));
  eq('no legacy --ui-* alias anywhere', legacy, []);
  eq('the --ui-* aliases are no longer defined', styleFiles().filter((f) => /--ui-[\w-]+\s*:/.test(readStyle(f))), []);
  // The strip legend sits in the context bar, outside .sched: it needs the strip colours too (#194).
  const strips = rules(readStyle('schedule.css')).find((r) => /--strip-int-day/.test(r.body));
  eq('the strip legend gets the strip colours in the context bar', strips?.path[0].split(/,\s*/).includes('.sched-legend'), true);
  // All of them: every strip colour schedule.css uses is defined there (more may come – D-138), at least these eight.
  const stripDefs = [...declMap(strips?.body ?? '').keys()].filter((k) => k.startsWith('--strip-'));
  const stripUsed = [...new Set([...readStyle('schedule.css').matchAll(/var\((--strip-[\w-]+)/g)].map((m) => m[1]))];
  const stripKnown = ['int-day', 'ext-day', 'int-night', 'ext-night', 'twilight', 'game', 'cine', 'other'].map((k) => `--strip-${k}`);
  eq('… all of them', [stripKnown.filter((k) => !stripDefs.includes(k)), stripUsed.filter((k) => !stripDefs.includes(k))], [[], []]);
  // One chip and one badge (#194, D-127): read from the cascade as it ends up – a later rule with the
  // same selector must not take the height, shape or frame back (as .cf-chip once did).
  const all = styleFiles().flatMap((f) => rules(readStyle(f)).filter((r) => r.path.length === 1).map((r) => ({ f, r })));
  const final = (sel: string) => {
    const m = new Map<string, string>();
    for (const { r } of all) if (r.path[0].split(/,\s*/).includes(sel)) for (const [p, v] of declMapEntries(r.body)) m.set(p, v);
    return m;
  };
  const pick = (m: Map<string, string>, keys: string[]) => keys.map((k) => m.get(k));
  // One table look (#194 part 4): compact cells, hairline rows, small muted headers.
  for (const sel of ['.budget-table td', '.stats-table td'])
    eq(`table cell ${sel}`, pick(final(sel), ['padding', 'border-bottom']), ['var(--sp-1) var(--sp-2)', '1px solid var(--border)']);
  for (const sel of ['.budget-table th', '.stats-sort'])
    eq(`table header ${sel}: 12 px / 600 / --text-2`, pick(final(sel), ['font-size', 'font-weight', 'color']), ['var(--fs-mini)', '600', 'var(--text-2)']);
  for (const sel of ['.bible-chip', '.sn-chip', '.bd-chip-open', '.bb-hl-chip'])
    eq(`chip ${sel}: --chip-h, --fs-mini`, pick(final(sel), ['min-height', 'font-size']), ['var(--chip-h)', 'var(--fs-mini)']);
  for (const sel of ['.bible-chip', '.sn-chip', '.bd-chip', '.bb-hl-chip'])
    eq(`chip ${sel}: pill`, final(sel).get('border-radius'), 'var(--r-chip)');
  for (const sel of ['.badge', '.hub-badge', '.sn-badge', '.budget-badge', '.ver-src'])
    eq(`badge ${sel}: pill, 11 px / 600, 18 px line`, pick(final(sel), ['border-radius', 'font-size', 'font-weight', 'line-height']), ['var(--r-pill)', 'var(--fs-micro)', '600', '18px'].map((v, i) => (i === 0 && sel !== '.badge' ? 'var(--r-chip)' : v)));
  // Badges are outlined in their text colour and sit on their own plate (#194 part 6).
  for (const sel of ['.hub-badge', '.sn-badge', '.ver-src'])
    eq(`badge ${sel}: frame in its text colour`, final(sel).get('border'), '1px solid currentColor');
  eq('badge .ver-src: own plate (contrast on a pressed item)', final('.ver-src').get('background'), 'var(--bg-panel)');
  for (const sel of ['.ver-src-both', '.ver-src-drive', '.ver-src-warn'])
    eq(`badge ${sel}: no separate frame colour`, final(sel).has('border-color'), false);
  // Versions dialog (#194 part 6): item cards and choices are cards, the pressed one has a 3:1 frame,
  // hover only where there is a mouse.
  for (const sel of ['.ver-item', '.ver-choice']) eq(`card ${sel}: --r-3`, final(sel).get('border-radius'), 'var(--r-3)');
  for (const sel of [".ver-item[aria-pressed='true']", ".hub-template[aria-pressed='true']", ".bb-type[aria-pressed='true']"])
    eq(`pressed ${sel}: --accent-text frame`, final(sel).get('border-color'), 'var(--accent-text)');
  eq('pressed .ver-item: inset ring in --accent-text', final(".ver-item[aria-pressed='true']").get('box-shadow'), 'inset 0 0 0 1px var(--accent-text)');
  const verHover = rules(readStyle('versions.css')).filter((r) => /:hover/.test(r.path[r.path.length - 1]));
  eq('versions.css: hover only under @media (hover: hover)', verHover.length > 0 && verHover.every((r) => r.path[0] === '@media (hover: hover)'), true);
  // Fields (#194 part 2): one height, one shape, one frame – read over the whole cascade.
  for (const sel of ['.bible-input', '.bb-field', '.hub-input', '.sn-filters select', '.sb-filters select', '.thread-form textarea', '.sched-date', '.sched-call'])
    eq(`field ${sel}: --ctl-h (44 px on touch)`, final(sel).get('min-height'), 'var(--ctl-h)');
  for (const sel of ['.bible-input', '.bb-field', '.hub-input', '.sn-filters select', '.sb-filters select', '.thread-form textarea'])
    eq(`field ${sel}: --r-2, --border-ctl, --bg-input`, pick(final(sel), ['border-radius', 'border', 'background']), ['var(--r-2)', '1px solid var(--border-ctl)', 'var(--bg-input)']);
  const focus = all.find(({ r }) => /textarea:not\(\.invalid\):focus-visible/.test(r.path[0]) && !/:not\(:focus-visible\)/.test(r.path[0]));
  eq('one focus look for every field: accent boundary, ring at offset 0, not on .invalid', pick(declMap(focus?.r.body ?? ''), ['border-color', 'outline', 'outline-offset']), ['var(--accent)', '2px solid var(--focus-ring)', '0']);
  // Cards (#194 part 3): the coloured left edge (tag, lane, conflict) is declared after the frame.
  for (const sel of ['.sn-item', '.cf-item', '.ab-card', '.cv-lane-tip']) {
    const keys = [...final(sel).keys()];
    eq(`card ${sel}: coloured left edge after the frame`, keys.indexOf('border-left') > keys.indexOf('border') && keys.indexOf('border') >= 0, true);
  }
  for (const sel of ['.sched-day', '.budget-card', '.budget-kpi', '.hub-card', '.export-card'])
    eq(`surface card ${sel}`, pick(final(sel), ['background', 'border', 'border-radius', 'box-shadow']), ['var(--bg-panel)', '1px solid var(--border)', 'var(--r-3)', 'var(--sh-1)']);
  for (const sel of ['.sn-item', '.rev-item', '.thread-item', '.cf-item', '.hub-template', '.stat', '.ab-card'])
    eq(`item card ${sel}`, pick(final(sel), ['background', 'border-radius']), ['var(--bg-app)', 'var(--r-3)']);
  eq('the conflict filter keeps the chip frame on all four sides', [...final('.cf-chip').keys()].filter((p) => p.startsWith('border')), []);
  // Final check across the windows (#194): touch sizes on a coarse pointer, no colour under text.
  const coarse = rules(readStyle('layout.css')).filter((r) => r.path[0] === '@media (pointer: coarse)');
  const touchSel = coarse.filter((r) => /min-height:\s*var\(--ctl-h\)/.test(r.body)).flatMap((r) => r.path[1].split(/,\s*/));
  for (const sel of ['.legend-del', '.drag-handle', '.reorder-h button', '.card-foot .chip', '.thread-del', '.banner-del'])
    eq(`touch size on a coarse pointer: ${sel}`, touchSel.includes(sel), true);
  // …and no later rule outside the media block takes a smaller literal size back (as threads.css did).
  for (const sel of ['.legend-del', '.drag-handle', '.reorder-h button', '.card-foot .chip', '.thread-del', '.banner-del'])
    eq(`no fixed smaller size wins over the touch rule: ${sel}`, pick(final(sel), ['min-width', 'min-height']).filter((v) => v && /^\d/.test(v)), []);
  eq('a colour swatch has a touch-size press area', coarse.some((r) => r.path[1] === '.swatch::after' && /var\(--touch\)/.test(r.body) && /content:/.test(r.body)) && coarse.some((r) => r.path[1] === '.swatch' && /position:\s*relative/.test(r.body)), true);
  eq('no white text on the active scene', all.filter(({ r }) => r.path[0].includes('.scene-item.active') && /color:\s*var\(--on-solid\)/.test(r.body)).length, 0);
  eq('the active scene keeps normal text (no scene colour under it)', pick(final('.scene-item.active'), ['background', 'color']), ['var(--accent-weak)', undefined]);
  eq('the inspector description stays a tall area', final('.bb-field.bb-area').get('min-height'), '110px');
  const t = declMap(lightRoot.body);
  eq('chips are 24 px with a mouse, the touch size on a coarse pointer', [t.get('--chip-h'), /--chip-h:\s*var\(--touch\)/.test(tokens)], ['24px', true]);
}

function declMapEntries(body: string): [string, string][] {
  return [...declMap(body)];
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
