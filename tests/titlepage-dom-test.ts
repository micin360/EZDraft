// Title page, intro pages, header and footer in the print DOM and the dialog (#344, D-168). The app's
// modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject, pageGeometry } = await import('../src/types');
const { TitlePageView } = await import('../src/titlepageview');
const { applyMetaStep, metaStep } = await import('../src/titlepage');
const { lockPages, pagesOf } = await import('../src/pagelock');
const { pageRules } = await import('../src/paginate');
const { parseFdx, toFdx } = await import('../src/fdx');
const { parseFountain, toFountain } = await import('../src/fountain');
type Block = import('../src/types').Block;
type MetaValues = import('../src/titlepage').MetaValues;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

(window as unknown as { print: () => void }).print = () => {};
const root = document.createElement('div');
root.id = 'print-root';
document.body.append(root);

const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const p = newProject([B('s1', 'scene', 'INT. BYT - DEN'), ...Array.from({ length: 90 }, (_, i) => B(`a${i}`, 'action', `Akce ${i} pro posun stránky dál.`))]);
p.meta.title = 'Ruiny';
p.meta.draftDate = '2. verze';
const scenes = getScenes(p.blocks);
const ctx = { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) };
const script = () => [...root.querySelectorAll<HTMLElement>('.print-page:not(.title-page):not(.intro-page)')];

// ---- as before without the new fields
printProject(p, DEFAULT_PRINT, ctx);
await settle();
const pages = script();
eq('several script pages', pages.length >= 2, true);
eq('without templates: page 1 unnumbered, then „2.“ top right', [pages[0].querySelector('.pnum'), pages[1].querySelector('.pnum')?.textContent, root.querySelectorAll('.phf').length], [null, '2.', 0]);
eq('the title page as before', [root.querySelector('.title-page .tp-title')?.textContent, root.querySelector('.tp-right .tp-date')?.textContent, root.querySelector('.tp-subtitle')], ['Ruiny', '2. verze', null]);
eq('no intro pages', root.querySelectorAll('.intro-page').length, 0);

// ---- the new fields
Object.assign(p.meta, { subtitle: 'Příběh', contact: 'Vlevo', contactR: 'Vpravo', intro: '>MOTTO<\n===\nPostavy', hdrL: '{{title}}', hdrR: '{{pg}}/{{pages}}', ftrC: '{{draft}} · {{rev}}' });
p.revisions.list = [{ id: 'r1', name: 'Modrá', colorIndex: 0, date: '2026-12-20', locked: false } as never];
p.revisions.current = 'r1';
printProject(p, DEFAULT_PRINT, ctx);
await settle();
const all = [...root.querySelectorAll<HTMLElement>('.print-page')];
eq('order: title page, two intro pages, then the script', all.slice(0, 4).map((x) => (x.classList.contains('title-page') ? 'title' : x.classList.contains('intro-page') ? 'intro' : 'script')), ['title', 'intro', 'intro', 'script']);
eq('the title page: subtitle, both contacts', [root.querySelector('.tp-subtitle')?.textContent, root.querySelector('.tp-contact')?.textContent, root.querySelector('.tp-right .tp-contact-r')?.textContent], ['Příběh', 'Vlevo', 'Vpravo']);
eq('the intro: a centred line, no number, no header', [root.querySelector('.intro-page .intro-line.center')?.textContent, root.querySelector('.intro-page .pnum, .intro-page .phf')], ['MOTTO', null]);
const sp = script();
const n = sp.length;
eq('page 1 without header and footer (not „i na první straně“)', [sp[0].querySelector('.phf'), sp[0].querySelector('.pnum')], [null, null]);
eq('page 2: header left and right, footer in the middle, no plain number', [sp[1].querySelector('.phf-top .phf-l')?.textContent, sp[1].querySelector('.phf-top .phf-r')?.textContent, sp[1].querySelector('.phf-bottom .phf-c')?.textContent, sp[1].querySelector('.pnum')], ['Ruiny', `2/${n}`, '2. verze · Modrá', null]);
eq('a page with a header is marked (the revision line goes under it)', sp[1].classList.contains('has-hf'), true);
p.meta.hfFirst = '1';
printProject(p, DEFAULT_PRINT, ctx);
eq('„i na první straně“: page 1 has them', script()[0].querySelector('.phf-top .phf-r')?.textContent, `1/${n}`);

// ---- leaving out the title page and the intro pages
printProject(p, { ...DEFAULT_PRINT, titlePage: false, intro: false }, ctx);
eq('without title page and intro pages', [root.querySelectorAll('.title-page').length, root.querySelectorAll('.intro-page').length], [0, 0]);
printProject(p, { ...DEFAULT_PRINT, titlePage: false, intro: true }, ctx);
eq('only the intro pages', [root.querySelectorAll('.title-page').length, root.querySelectorAll('.intro-page').length], [0, 2]);
printProject(p, { ...DEFAULT_PRINT, onlyRevised: true }, ctx);
eq('only revised pages: no title or intro pages', [root.querySelectorAll('.title-page').length, root.querySelectorAll('.intro-page').length], [0, 0]);
printProject(p, DEFAULT_PRINT, { ...ctx, sides: { sceneIds: new Set(['s1']), label: 'SIDES' } });
eq('sides: their own header, no templates', [root.querySelectorAll('.phf').length, root.querySelector('.pnum')?.textContent], [0, '1.']);
eq('sides: no title page, no intro pages', [root.querySelectorAll('.title-page').length, root.querySelectorAll('.intro-page').length], [0, 0]);

// ---- the export dialog (#335, D-162): the title and intro pages don't depend on the page range; the watermark covers them
printProject(p, { ...DEFAULT_PRINT, range: [{ from: 2, to: 2 }], watermark: 'KONCEPT' }, ctx);
eq('a page range: the title and intro pages still printed', [root.querySelectorAll('.title-page').length, root.querySelectorAll('.intro-page').length], [1, 2]);
eq('…and one watermark for every printed page', root.querySelectorAll('.print-watermark').length, 1);
// 56 lines: one A4 sheet (58 lines), two Letter sheets (54) – the intro pages follow the paper of this export.
{
  const keep = p.meta.intro;
  p.meta.intro = Array.from({ length: 56 }, (_, i) => `Řádek ${i + 1}`).join('\n');
  const sheets = (paper: 'a4' | 'letter') => {
    printProject({ ...p, pageSize: 'a4' }, { ...DEFAULT_PRINT, paper }, ctx);
    return root.querySelectorAll('.intro-page').length;
  };
  eq('the intro pages on the paper of the export (A4 project: A4 1 sheet, Letter 2)', [sheets('a4'), sheets('letter')], [1, 2]);
  p.meta.intro = keep;
}
// A header-less template (only a footer): the revision line stays where it was.
{
  const keep = { ...p.meta };
  Object.assign(p.meta, { hdrL: '', hdrR: '', hdrC: '', ftrC: '{{pg}}' });
  printProject(p, DEFAULT_PRINT, ctx);
  eq('only a footer: the page is not marked as having a header', [script()[1].classList.contains('has-hf'), script()[1].querySelector('.phf-bottom .phf-c')?.textContent], [false, '2']);
  p.meta = keep;
}

// ---- markup in a template stays text
p.meta.hdrL = '<img src=x onerror=alert(1)>{{title}}';
printProject(p, DEFAULT_PRINT, ctx);
eq('a template is text, never markup', [root.querySelectorAll('img').length, script()[1].querySelector('.phf-l')?.textContent], [0, '<img src=x onerror=alert(1)>Ruiny']);

// ---- CSS: the page parts are styled outside @media print (the dialog's preview uses them)
const css = readProjectFile('src/styles/titlepage.css');
eq('the page parts and the preview have their rules', ['.tp-subtitle', '.tp-right', '.intro-line.center', '.phf-top', '.phf-bottom', '.has-hf .prev-head', '.tpv-paper'].every((s) => css.includes(s)), true);
eq('the stylesheet is imported', readProjectFile('src/styles.css').includes("@import './styles/titlepage.css';"), true);
eq('the print dialog has the intro option', readProjectFile('index.html').includes('name="intro"'), true);

// ---- the dialog
{
  const q = newProject([B('a', 'action', 'x')]);
  Object.assign(q.meta, { title: 'Film', intro: 'Jedna\n===\nDvě', hdrR: '{{pg}}.' });
  (q.meta as unknown as Record<string, string>).pid = 'keep-me'; // another feature's field (D-163)
  const dlg = document.createElement('dialog');
  document.body.append(dlg);
  (q.meta as unknown as Record<string, string>).lang = 'en'; // the script's language (#303)
  let saved: { next: MetaValues; size: string; lang: string } | null = null;
  let locked: string | null = null;
  const view = new TitlePageView(dlg, {
    project: () => q,
    locked: () => locked,
    save: (next, size, lang) => {
      saved = { next, size, lang };
      return true;
    },
    pages: () => ({ pageCount: 12 }),
  });
  view.open('title');
  await settle();
  const field = (name: string) => dlg.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  eq('the fields are filled in', [field('title').value, field('hdrR').value, field('subtitle').value], ['Film', '{{pg}}.', '']);
  eq('the script’s language is shown', dlg.querySelector<HTMLSelectElement>('select[name="lang"]')?.value, 'en');
  dlg.querySelector<HTMLSelectElement>('select[name="lang"]')!.value = 'cs';
  eq('three tabs, the first selected', [...dlg.querySelectorAll('[role=tab]')].map((t) => t.getAttribute('aria-selected')), ['true', 'false', 'false']);
  eq('the title page in the preview', dlg.querySelector('.tpv-paper .tp-title')?.textContent, 'Film');
  field('subtitle').value = 'Nový podtitul';
  field('subtitle').dispatchEvent(new Event('input', { bubbles: true }));
  eq('the preview follows typing', dlg.querySelector('.tpv-paper .tp-subtitle')?.textContent, 'Nový podtitul');
  view.select('intro');
  const tas = () => [...dlg.querySelectorAll<HTMLTextAreaElement>('#tpv-panel-intro textarea')];
  eq('two intro pages', tas().map((t) => t.value), ['Jedna', 'Dvě']);
  const btn = (label: string) => [...dlg.querySelectorAll<HTMLButtonElement>('#tpv-panel-intro button')].find((b) => b.getAttribute('aria-label') === label)!;
  btn('Posunout stranu dozadu 1').click();
  eq('moved', tas().map((t) => t.value), ['Dvě', 'Jedna']);
  [...dlg.querySelectorAll<HTMLButtonElement>('#tpv-panel-intro > button')][0].click();
  tas()[2].value = 'Tři';
  btn('Odebrat tuto úvodní stranu (vrátí ji Zrušit) 1').click();
  eq('added and removed', tas().map((t) => t.value), ['Jedna', 'Tři']);
  view.select('hf');
  eq('the header in the preview (page 2)', dlg.querySelector('.tpv-paper .phf-top .phf-r')?.textContent, '2.');
  field('ftrC').focus();
  [...dlg.querySelectorAll<HTMLButtonElement>('.tpv-chips button')].find((b) => b.textContent === 'Název')!.click();
  eq('a placeholder goes into the focused field', field('ftrC').value, '{{title}}');
  eq('…and the preview shows it filled in', dlg.querySelector('.tpv-paper .phf-bottom .phf-c')?.textContent, 'Film');
  dlg.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  await settle();
  const s = saved as unknown as { next: MetaValues; size: string; lang: string };
  eq('only the changed fields are sent', Object.keys(s.next).sort(), ['ftrC', 'intro', 'subtitle']);
  eq('the language is saved apart from the step', [s.lang, 'lang' in s.next], ['cs', false]);
  eq('saved values', [s.next.subtitle, s.next.intro, s.next.ftrC, s.next.hfFirst, s.size], ['Nový podtitul', 'Jedna\n===\nTři', '{{title}}', undefined, 'a4']);
  eq('another feature’s field is never among the values (it stays as it is)', 'pid' in s.next, false);
  eq('closed after saving', dlg.open, false);
  saved = null;
  locked = 'Jen pro čtení';
  view.open('hf');
  eq('read-only: Uložit disabled, the reason shown', [dlg.querySelector<HTMLButtonElement>('.btn.primary')!.disabled, dlg.textContent?.includes('Jen pro čtení')], [true, true]);
  eq('opened on the asked tab', dlg.querySelector('[role=tab][aria-selected=true]')?.textContent, 'Záhlaví a zápatí');
  eq('cancel changes nothing', saved, null);
  dlg.querySelector<HTMLButtonElement>('.dlg-actions button:not(.primary)')!.click();
  eq('Zrušit closes, nothing saved', [dlg.open, saved], [false, null]);
  locked = null;

  // A colleague's change that comes while the dialog is open stays (D-140): only the writer's own fields are a step.
  view.open('title');
  q.meta = { ...q.meta, hdrR: 'B', intro: 'Od kolegy' };
  q.pageSize = 'letter';
  field('title').value = 'Můj název';
  dlg.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  await settle();
  const c = saved as unknown as { next: MetaValues; size: 'a4' | 'letter'; lang: string };
  const step = metaStep(q, c.next, c.size)!;
  applyMetaStep(q, step, 'redo');
  eq('the colleague’s fields and paper stay, the writer’s title saved, other fields kept', [q.meta.hdrR, q.meta.intro, q.pageSize, q.meta.title, (q.meta as unknown as Record<string, string>).pid], ['B', 'Od kolegy', 'letter', 'Můj název', 'keep-me']);

  // Opened and saved without a change: no step, even for an intro text the dialog would write otherwise.
  q.meta = { ...q.meta, intro: '\n\nA  \n=====\n\nB', hfFirst: 'x' };
  saved = null;
  view.open('intro');
  dlg.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  await settle();
  const u = saved as unknown as { next: MetaValues; size: 'a4' | 'letter' };
  eq('saved untouched: nothing sent, no step', [Object.keys(u.next).length, metaStep(q, u.next, u.size)], [0, null]);
}

// ---- #637: more lines in the author, the source and any other field: shown, kept, saved, exported
{
  const q = newProject([B('a', 'scene', 'INT. A')]);
  const lines = { title: 'Film', author: 'Jana Nováková\nPetr Svoboda', source: 'Podle románu\nEvy Malé', contact: 'Praha\n123' };
  q.meta = { ...q.meta, ...parseFdx(toFdx({ ...q.meta, ...lines }, q.blocks)).meta };
  eq('#637: the import brings the lines', [q.meta.author, q.meta.source], [lines.author, lines.source]);
  const dlg = document.createElement('dialog');
  document.body.append(dlg);
  let sent: MetaValues[] = [];
  let locked: string | null = null;
  const view = new TitlePageView(dlg, {
    project: () => q,
    locked: () => locked,
    save: (next, size) => {
      sent.push(next);
      const s = metaStep(q, next, size);
      return !s || applyMetaStep(q, s, 'redo') === 'applied';
    },
    pages: () => ({ pageCount: 1 }),
  });
  const field = (name: string) => dlg.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  const type = (name: string, v: string) => {
    field(name).value = v;
    field(name).dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (name: string, init: KeyboardEventInit) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    field(name).dispatchEvent(e);
    return e.defaultPrevented;
  };
  const kind = (name: string) => [field(name).tagName, Number((field(name) as HTMLTextAreaElement).rows)]; // happy-dom: a string
  view.open('title');
  eq('#637: every author on their line in the field, as high as its lines', [field('author').value, kind('author'), field('source').value, kind('source')], [lines.author, ['TEXTAREA', 2], lines.source, ['TEXTAREA', 2]]);
  eq('#637: …and in the preview', [dlg.querySelector('.tpv-paper .tp-author')?.textContent, dlg.querySelector('.tpv-paper .tp-source')?.textContent], [lines.author, lines.source]);
  eq('#637: the preview and the print keep the lines of every field', ['title', 'subtitle', 'credit', 'author', 'source', 'right'].filter((c) => !new RegExp(`\\.tp-${c}(?:,\\s*\\.tp-source)? \\{[^}]*white-space: pre-wrap`).test(css)), []);
  type('title', 'Film 2');
  q.meta = { ...q.meta, contact: 'Od kolegy' };
  eq('#637: Enter saves from the author too', [key('author', { key: 'Enter' }), dlg.open], [true, false]);
  eq('#637: only the edited field sent, the lines and the colleague’s change stay', [sent, q.meta.title, q.meta.author, q.meta.source, q.meta.contact], [[{ title: 'Film 2' }], 'Film 2', lines.author, lines.source, 'Od kolegy']);
  view.open('title');
  eq('#637: Shift+Enter and Enter of a word being composed are left to the field', [key('author', { key: 'Enter', shiftKey: true }), key('author', { key: 'Enter', isComposing: true }), key('author', { key: 'a' }), dlg.open], [false, false, false, true]);
  type('author', `${lines.author}\nIvo Velký`);
  eq('#637: a line added – the field grows', kind('author'), ['TEXTAREA', 3]);
  sent = [];
  dlg.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  eq('#637: the edited author saved with its lines', [sent, dlg.open], [[{ author: 'Jana Nováková\nPetr Svoboda\nIvo Velký' }], false]);
  eq('#637: …and exported', [parseFdx(toFdx(q.meta, q.blocks)).meta.author, parseFountain(toFountain(q.meta, q.blocks)).meta.author], [q.meta.author, q.meta.author]);

  // One line: one line high; the other fields are as before, unless more lines came into them (Fountain).
  Object.assign(q.meta, { author: 'Eva', source: '', title: 'Film' });
  view.open('title');
  eq('#637: one line high with one line or none', [kind('author'), kind('source')], [['TEXTAREA', 1], ['TEXTAREA', 1]]);
  type('author', Array.from({ length: 30 }, (_, i) => `A ${i}`).join('\n'));
  eq('#637: a long list scrolls', kind('author'), ['TEXTAREA', 8]);
  eq('#637: the other fields stay one-line inputs', ['title', 'subtitle', 'credit', 'draftDate'].map((n) => field(n).tagName), Array(4).fill('INPUT'));
  dlg.close();
  Object.assign(q.meta, parseFountain('Title:\n    Film\n    o lese\nCredit:\n    Napsal\n    a kreslil\nDraft date:\n    1. 2. 2026\n    verze 2\n\nINT. A').meta, { subtitle: 'Drama\nz hor' });
  view.open('title');
  eq('#637: more lines in any other field shown too', ['title', 'subtitle', 'credit', 'draftDate'].map((n) => [field(n).value, ...kind(n)]), [['Film\no lese', 'TEXTAREA', 2], ['Drama\nz hor', 'TEXTAREA', 2], ['Napsal\na kreslil', 'TEXTAREA', 2], ['1. 2. 2026\nverze 2', 'TEXTAREA', 2]]);
  eq('#637: …in its label, in the same order', [...dlg.querySelectorAll('#tpv-panel-title > label')].slice(0, 6).map((l) => l.querySelector('input, textarea')?.getAttribute('name')), ['title', 'subtitle', 'credit', 'author', 'source', 'draftDate']);
  sent = [];
  eq('#637: saved untouched – nothing sent', [key('title', { key: 'Enter' }), sent], [true, [{}]]);
  view.open('title');
  eq('#637: opened with the title of more lines focused, Enter in a contact stays a new line', [document.activeElement === field('title'), key('contact', { key: 'Enter' }), dlg.open], [true, false, true]);
  type('title', 'Film\no horách');
  eq('#637: a title of more lines edited – the preview', dlg.querySelector('.tpv-paper .tp-title')?.textContent, 'Film\no horách');
  sent = [];
  key('title', { key: 'Enter' });
  eq('#637: …and saved', sent, [{ title: 'Film\no horách' }]);
  const odd = 'Eva\r\nIvo\u200B';
  Object.assign(q.meta, { title: 'Film', author: odd });
  sent = [];
  view.open('title');
  type('subtitle', 'Drama');
  key('author', { key: 'Enter' });
  eq('#637: an untouched author stays to the letter', [sent, q.meta.author === odd], [[{ subtitle: 'Drama' }], true]);
  view.open('title');
  eq('#637: one line again – an input again', [field('title').tagName, field('title').value], ['INPUT', 'Film']);
  dlg.close();
  sent = [];
  locked = 'Jen pro čtení';
  view.open('title');
  eq('#637: read-only – Enter saves nothing and adds no line', [key('author', { key: 'Enter' }), sent, dlg.open], [true, [], true]);
  dlg.close();
}

// ---- #345: another paper with locked pages is asked first (the host's save a Promise of the answer)
{
  const q = newProject([B('a', 'action', 'x')]);
  const dlg = document.createElement('dialog');
  document.body.append(dlg);
  let answer = false;
  let asked = 0;
  const view = new TitlePageView(dlg, {
    project: () => q,
    locked: () => null,
    save: async (_next, size) => {
      asked++;
      if (!answer) return false;
      q.pageSize = size;
      return true;
    },
    pages: () => ({ pageCount: 1 }),
  });
  view.open('title');
  await settle();
  const sel = dlg.querySelector<HTMLSelectElement>('select[name="pageSize"]')!;
  const was = q.pageSize;
  const other = was === 'a4' ? 'letter' : 'a4';
  sel.value = other;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  dlg.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  await settle();
  eq('declined: the paper back to the project’s, the dialog open, nothing changed', [asked, sel.value, dlg.open, q.pageSize], [1, was, true, was]);
  answer = true;
  sel.value = other;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  dlg.querySelector<HTMLButtonElement>('.btn.primary')!.click();
  await settle();
  eq('accepted: the paper changed, the dialog closed', [asked, q.pageSize, dlg.open], [2, other, false]);
}

// ---- the preview of the header shows a page as it is printed (#719)
{
  const q = newProject([B('a', 'action', 'x')]);
  const dlg = document.body.appendChild(document.createElement('dialog'));
  const view = new TitlePageView(dlg, { project: () => q, locked: () => null, save: () => true, pages: () => ({ pageCount: 12 }) });
  view.open('hf');
  await settle();
  const put = (name: string, set: (x: HTMLInputElement) => void) => {
    const x = dlg.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    set(x);
    x.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const shown = () => [dlg.textContent!.match(/Náhled strany \d+/)?.[0], dlg.querySelector('.tpv-paper .phf-top .phf-r')?.textContent];
  eq('#719: no template: page 2 with its number', shown(), ['Náhled strany 2', '2.']);
  put('hfFirst', (x) => (x.checked = true));
  eq('… also with „i na první straně“ ticked (page 1 has no number)', shown(), ['Náhled strany 2', '2.']);
  put('hdrL', (x) => (x.value = '   '));
  eq('… only spaces are no template', shown(), ['Náhled strany 2', '2.']);
  put('hdrR', (x) => (x.value = 'str. {{pg}}'));
  eq('… with a template and ticked: page 1', shown(), ['Náhled strany 1', 'str. 1']);
  put('hfFirst', (x) => (x.checked = false));
  eq('… with a template, not ticked: page 2', shown(), ['Náhled strany 2', 'str. 2']);
  dlg.remove();
}

// ---- the preview fills in exactly what is printed (#726): the labels of locked pages, the revision by its colour's place
{
  const q = newProject([B('s1', 'scene', 'INT. BYT - DEN'), ...Array.from({ length: 90 }, (_, i) => B(`a${i}`, 'action', `Akce ${i} pro posun stránky dál.`))]);
  const paged = (size = q.pageSize) => pagesOf(q, q.blocks, pageGeometry(q), pageRules(q), size);
  q.pageLock = lockPages(q.blocks, paged());
  q.blocks.splice(3, 0, ...Array.from({ length: 40 }, (_, i) => B(`n${i}`, 'action', `Nová ${i}.`)));
  // As written by an app before D-169: named by its place in the list of then.
  q.revisions.list = [{ id: 'r1', name: 'Žlutá', colorIndex: 2, date: '2026-12-20', locked: false } as never];
  q.revisions.current = 'r1';
  Object.assign(q.meta, { title: 'Ruiny', draftDate: '2. verze', hdrL: '{{title}} {{draft}}', hdrR: '{{pg}}/{{pages}}', ftrC: '{{rev}}', ftrR: '{{date}}' });
  const line = (el: ParentNode) => ['.phf-top .phf-l', '.phf-top .phf-r', '.phf-bottom .phf-c', '.phf-bottom .phf-r'].map((s) => el.querySelector(s)?.textContent);
  const printed = async () => {
    printProject(q, DEFAULT_PRINT, { ...ctx, scenes: getScenes(q.blocks) });
    await settle();
    return script()[1];
  };
  const dlg = document.body.appendChild(document.createElement('dialog'));
  const view = new TitlePageView(dlg, { project: () => q, locked: () => null, save: () => true, pages: paged });
  view.open('hf');
  await settle();
  const paper = await printed();
  const count = paged().labels!.at(-1);
  eq('#726: printed on the second page', line(paper).slice(0, 3), ['Ruiny 2. verze', `1A/${count}`, 'Růžová']);
  eq('#726: the preview shows the same', line(dlg.querySelector('.tpv-paper')!), line(paper));
  // Another paper chosen: its own pages (the lock off, so that their number differs).
  const [lock, blocks] = [q.pageLock, q.blocks];
  delete q.pageLock;
  q.blocks = [...blocks, ...Array.from({ length: 900 }, (_, i) => B(`k${i}`, 'action', 'Další.'))];
  const paperSel = dlg.querySelector<HTMLSelectElement>('select[name="pageSize"], select[name="size"]') ?? [...dlg.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === 'letter'))!;
  const own = q.pageSize;
  const other = own === 'a4' ? 'letter' : 'a4';
  paperSel.value = other;
  paperSel.dispatchEvent(new Event('change', { bubbles: true }));
  eq('… on another paper chosen its own number of pages', [line(dlg.querySelector('.tpv-paper')!)[1], paged(own).pageCount !== paged(other).pageCount], [`2/${paged(other).pageCount}`, true]);
  paperSel.value = own;
  // … and when a colleague changes it, not chosen here: theirs, as it will be saved.
  q.pageSize = other;
  paperSel.dispatchEvent(new Event('change', { bubbles: true }));
  eq('… a paper the colleague chose meanwhile', line(dlg.querySelector('.tpv-paper')!)[1], `2/${paged(other).pageCount}`);
  q.pageSize = own;
  q.pageLock = lock;
  q.blocks = blocks;
  paperSel.dispatchEvent(new Event('change', { bubbles: true }));
  eq('… and calls the page by its label', /Náhled strany 1A/.test(dlg.textContent!), true);
  dlg.close();
  for (const f of ['hdrL', 'hdrR', 'ftrC', 'ftrR'] as const) q.meta[f] = '';
  view.open('hf');
  await settle();
  eq('#726: no template: the number as printed', [dlg.querySelector('.tpv-paper .phf-top .phf-r')?.textContent, (await printed()).querySelector('.pnum')?.textContent], ['1A.', '1A.']);
  dlg.remove();
}

// The export dialog's checkbox (exportdialog.ts) needs RadioNodeList.value, which happy-dom can't set: checked in the browser (/browser).

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
