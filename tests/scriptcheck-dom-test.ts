// The panel „Kontrola scénáře“ in a DOM (#180, D-123): groups and counts, a click jumps to the block or
// the Bible, „Ignorovat“ / „Vrátit“ on this device only, focus kept, re-check after a change, Esc closes.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
const { ScriptCheckPanel, RECHECK_MS, GROUP_MAX } = await import('../src/scriptcheckview');
const { IGNORED_KEY, applyFix } = await import('../src/scriptcheck');
const { newProject } = await import('../src/types');
const { newEntity } = await import('../src/bible');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const p = newProject([
  { id: 's1', type: 'scene', text: 'INT. KUCHYŇ - DEN' },
  { id: 'c1', type: 'character', text: 'PETR' },
  { id: 'a1', type: 'action', text: 'Odejde.' },
  { id: 's2', type: 'scene', text: 'ZAHRADA - DEN' },
  { id: 'c2', type: 'character', text: 'JANA' },
  { id: 'd2', type: 'dialogue', text: 'Ahoj.' },
]);
const jana = newEntity('character', 'Jana');
const karel = newEntity('character', '<b>Karel</b>');
p.bible.entities.push(jana, karel);

const mem = new Map<string, string>();
const log: string[] = [];
let proj = 'file:a';
const panel = document.createElement('aside');
panel.hidden = true;
document.body.append(panel);
const host = {
  project: () => p,
  projKey: () => proj,
  goToBlock: (id: string) => log.push(`go ${id}`),
  openInBible: (id: string) => log.push(`bible ${id}`),
  showPanel: (open: boolean) => {
    panel.hidden = !open;
    log.push(`panel ${open}`);
  },
  restoreCaret: () => log.push('caret'),
  storage: () => ({ getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }),
  caret: 0,
  caretIndex: () => host.caret,
  /** The element with the caret while the script is focused (null = focus elsewhere). */
  caretId: null as string | null,
  caretBlockId: () => host.caretId,
  ro: false,
  readOnly: () => host.ro,
  // As main.ts: the fix applied to the script (one step), the caret where the fix says.
  fix: (f: import('../src/scriptcheck').Finding): { at: number } | { error: string } => {
    if (host.ro) return { error: 'Projekt je jen pro čtení.' };
    const r = applyFix(p, f);
    if (!r) return { error: 'Nález už neplatí – seznam je obnovený.' };
    const before = p.blocks;
    p.blocks = r.blocks;
    log.push(`fix ${f.kind}${r.focus ? ' focus' : ''}`);
    if (r.focus) {
      (document.activeElement as HTMLElement | null)?.blur();
      host.caretId = r.focus; // the caret in the new reply, the script focused
    }
    const at = r.blocks.findIndex((b) => b.id === f.blockId);
    return { at: at >= 0 ? at : before.findIndex((b) => b.id === f.blockId) };
  },
};
const ck = new ScriptCheckPanel(panel, host);
const groups = () => [...panel.querySelectorAll('.ck-group h3')].map((h) => h.textContent);
const items = () => [...panel.querySelectorAll('.ck-item .ck-text')].map((t) => t.textContent);
const summary = () => panel.querySelector('.ck-summary')?.textContent;

ck.toggle();
eq('opened through the host', [ck.isOpen, panel.hidden, log.pop()], [true, false, 'panel true']);
eq('groups with counts, in order', groups(), ['Postava bez repliky 1', 'Záhlaví bez INT./EXT. 1', 'Postava z Bible bez repliky 1']);
eq('summary', summary(), 'Nálezů: 3');
eq('names only as text (no markup from the Bible)', [panel.querySelector('b'), items()[2]], [null, 'Postava \u2068<b>Karel</b>\u2069 je v Bibli, ale ve scénáři nemá repliku ani přiřazenou scénu.']);
eq('severity said to screen readers', panel.querySelector('.ck-item .ck-sr')?.textContent, 'Upozornění: ');
eq('where', panel.querySelector('.ck-item .ck-where')?.textContent, 'Scéna 1');

const go = (i: number) => panel.querySelectorAll<HTMLButtonElement>('.ck-item [data-role="go"]')[i];
go(0).click();
eq('click jumps to the block', log.pop(), 'go c1');
go(2).click();
eq('a Bible finding opens the Bible', log.pop(), `bible ${karel.id}`);

// Ignore: hidden on this device, focus moves on to the next finding.
const toggleAt = (i: number) => panel.querySelectorAll<HTMLButtonElement>('.ck-item [data-role="toggle"]')[i];
toggleAt(0).focus();
toggleAt(0).click();
eq('ignored: gone from the list', [items().length, summary()], [2, 'Nálezů: 2 · skrytých: 1']);
eq('saved for this project only', Object.keys(JSON.parse(mem.get(IGNORED_KEY)!)), ['file:a']);
eq('focus moves to the neighbour finding', [(document.activeElement as HTMLElement | null)?.dataset.role, (document.activeElement as HTMLElement | null)?.closest('.ck-item')?.querySelector('.ck-text')?.textContent?.startsWith('Záhlaví')], ['go', true]);
const show = panel.querySelector<HTMLInputElement>('[data-role="show-hidden"]')!;
show.checked = true;
show.dispatchEvent(new Event('change'));
eq('show hidden: back, marked, with „Vrátit“', [items().length, panel.querySelectorAll('.ck-off').length, panel.querySelector('.ck-off [data-role="toggle"]')?.textContent], [3, 1, 'Vrátit']);
eq('focus kept on the checkbox', (document.activeElement as HTMLElement | null)?.dataset.role, 'show-hidden');
(panel.querySelector('.ck-off [data-role="toggle"]') as HTMLButtonElement).click();
eq('returned', [panel.querySelectorAll('.ck-off').length, summary()], [0, 'Nálezů: 3']);
// Ignoring a finding in the middle: the focus goes to the one after it, not to the first.
const setShow = (on: boolean) => {
  const cb = panel.querySelector<HTMLInputElement>('[data-role="show-hidden"]');
  if (!cb) return;
  cb.checked = on;
  cb.dispatchEvent(new Event('change'));
};
setShow(false);
toggleAt(1).focus();
toggleAt(1).click();
const fx = (document.activeElement as HTMLElement | null)?.closest('.ck-item')?.querySelector('.ck-text')?.textContent ?? String(document.activeElement?.tagName);
eq('focus on the next finding (not the first)', fx.slice(0, 20), 'Postava \u2068<b>Karel</b'.slice(0, 20));
setShow(true);
(panel.querySelector('.ck-off [data-role="toggle"]') as HTMLButtonElement).click(); // back
setShow(false);
eq('back to 3 shown', summary(), 'Nálezů: 3');

toggleAt(0).click();

// Another project: its own hidden findings.
proj = 'file:b';
ck.refresh(true);
eq('another project: nothing hidden there', summary(), 'Nálezů: 3');
proj = 'file:a';
ck.refresh(true);
eq('back: hidden again', summary(), 'Nálezů: 2 · skrytých: 1');

// A change: checked again a moment later, not at once.
p.blocks[3].text = 'EXT. ZAHRADA - DEN';
ck.refresh();
eq('not at once', groups().some((g) => g?.startsWith('Záhlaví')), true);
await wait(RECHECK_MS + 50);
eq('after the delay: fixed heading gone', groups().some((g) => g?.startsWith('Záhlaví')), false);
// Changed text → the hidden finding comes back (another id).
p.blocks[1].text = 'PETR (O.S.)';
ck.refresh(true);
eq('changed text: the hidden finding comes back', groups()[0], 'Postava bez repliky 1');

// Esc closes and returns to the script; a pending re-check is dropped.
ck.refresh();
panel.querySelector<HTMLButtonElement>('[data-role="go"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
eq('Esc: closed, caret back', [ck.isOpen, panel.hidden, log.slice(-2)], [false, true, ['panel false', 'caret']]);
p.blocks.push({ id: 'x', type: 'character', text: 'NOVÝ' });
await wait(RECHECK_MS + 50);
eq('closed: not drawn again', panel.textContent?.includes('NOVÝ'), false);
ck.refresh(true);
eq('closed: not drawn even at once', panel.textContent?.includes('NOVÝ'), false);

// Many findings: at most GROUP_MAX drawn per group, the rest counted.
p.bible.entities = [];
p.blocks = Array.from({ length: GROUP_MAX + 7 }, (_, i) => ({ id: `m${i}`, type: 'character' as const, text: `POSTAVA ${i}` }));
ck.open(true);
eq('group capped with a note', [panel.querySelectorAll('.ck-item').length, panel.querySelector('.ck-group p.muted')?.textContent], [GROUP_MAX, '… a dalších 7. Po opravě nebo skrytí se ukážou.']);
ck.open(false);

// Empty
p.blocks = [];
p.bible.entities = [];
ck.open(true);
eq('empty script: said so', [summary(), panel.querySelector('.sn-empty')?.textContent?.startsWith('Scénář je prázdný.')], ['Bez nálezů', true]);
p.blocks = [{ id: 'ok1', type: 'scene', text: 'INT. DŮM - DEN' }, { id: 'ok2', type: 'action', text: 'Ticho.' }];
ck.refresh(true);
eq('clean script: nothing to fix (not „empty“)', panel.querySelector('.sn-empty')?.textContent, 'Kontrola nenašla nic k opravě – formát i zápisy jmen a míst jsou v pořádku.');
p.blocks = [];
// Storage blocked: still works.
host.storage = () => null as never;
proj = 'file:c';
ck.refresh(true);
eq('no storage: still drawn', summary(), 'Bez nálezů');

// ---- #241: one-click fixes and next / previous finding
host.storage = () => null as never;
proj = 'file:fix';
p.bible.entities = [];
p.blocks = [
  { id: 'f1', type: 'scene', text: 'INT. A - DEN' },
  { id: 'f2', type: 'action', text: '  Odsazeno.' },
  { id: 'f3', type: 'action', text: '' },
  { id: 'f4', type: 'character', text: 'PETR' },
  { id: 'f5', type: 'scene', text: 'INT. B' },
  { id: 'f6', type: 'action', text: 'x' },
];
ck.open(true);
const fixBtn = (txt: string) => [...panel.querySelectorAll<HTMLElement>('.ck-item')].find((li) => li.querySelector('.ck-text')?.textContent?.startsWith(txt))?.querySelector<HTMLButtonElement>('[data-role="fix"]');
eq('fix buttons only for the format checks', [...panel.querySelectorAll('.ck-group')].map((g) => [g.querySelector('h3')?.firstChild?.textContent, !!g.querySelector('[data-role="fix"]')]), [
  ['Postava bez repliky', true],
  ['Prázdné řádky navíc', true],
  ['Úvodní mezery', true],
  ['Záhlaví bez denní doby', false],
]);
eq('fix button: label and tooltip with undo', [fixBtn('Akce začíná')?.textContent, fixBtn('Akce začíná')?.title], ['Odstranit mezery', 'Odstranit mezery na začátku řádků – vrátit jde Ctrl+Z']);
fixBtn('Prázdný řádek')!.focus();
fixBtn('Prázdný řádek')!.click();
eq('blank line deleted', [p.blocks.map((b) => b.id), log.pop()], [['f1', 'f2', 'f4', 'f5', 'f6'], 'fix blank-line']);
eq('element deleted: focus stays in the panel (neighbour)', panel.contains(document.activeElement), true);
// Fixed in place (#290): the caret goes to the fixed element, the panel lets the focus go.
fixBtn('Akce začíná')!.focus();
fixBtn('Akce začíná')!.click();
eq('fixed: text changed, finding gone', [p.blocks[1].text, log.pop(), panel.textContent?.includes('Akce začíná')], ['Odsazeno.', 'fix leading-space focus', false]);
eq('fixed in place: caret in the fixed element, not in the panel', [host.caretId, panel.contains(document.activeElement)], ['f2', false]);
host.caretId = null;
fixBtn('Postava')!.click();
eq('cue fixed: a reply, caret to the script (panel lets the focus go)', [p.blocks[3].type, log.pop(), panel.contains(document.activeElement)], ['dialogue', 'fix cue-no-dialogue focus', false]);
host.caretId = null;
eq('only the tip left (no fix)', [panel.querySelectorAll('[data-role="fix"]').length, summary()], [0, 'Nálezů: 1']);

// Stale finding / read-only.
p.blocks = [{ id: 'g1', type: 'scene', text: 'INT. A - DEN' }, { id: 'g2', type: 'action', text: ' x' }];
ck.refresh(true);
const stale = fixBtn('Akce začíná')!;
p.blocks[1] = { ...p.blocks[1], text: 'x' }; // fixed by typing meanwhile
stale.click();
eq('stale: said in the summary, list renewed', [summary(), panel.querySelectorAll('[data-role="fix"]').length], ['Bez nálezů · Nález už neplatí – seznam je obnovený.', 0]);
p.blocks[1] = { ...p.blocks[1], text: ' x' };
host.ro = true;
ck.refresh(true);
eq('read-only: fix disabled, said why', [fixBtn('Akce začíná')?.disabled, fixBtn('Akce začíná')?.title], [true, 'Projekt je jen pro čtení']);
host.ro = false;

// Next / previous: buttons with their shortcuts, from the caret, round the end, marked in the list.
p.blocks = [
  { id: 'n1', type: 'scene', text: 'INT. A - DEN' },
  { id: 'n2', type: 'action', text: ' a' },
  { id: 'n3', type: 'action', text: 'b' },
  { id: 'n4', type: 'action', text: '' },
  { id: 'n5', type: 'character', text: 'EVA' },
];
ck.refresh(true);
const nav = (r: string) => panel.querySelector<HTMLButtonElement>(`[data-role="${r}"]`)!;
eq('nav buttons: tooltips and aria-keyshortcuts', [nav('next').title, nav('next').getAttribute('aria-keyshortcuts'), nav('prev').title, nav('prev').getAttribute('aria-keyshortcuts')], ['Další problém (F8)', 'F8', 'Předchozí problém (Shift+F8)', 'Shift+F8']);
host.caret = 2;
log.length = 0;
nav('next').click();
const cur = () => panel.querySelector('.ck-current .ck-text')?.textContent;
eq('next from the caret', [log.pop(), summary()?.startsWith('Problém 2 z 3'), cur()?.startsWith('Prázdný')], ['go n4', true, true]);
eq('current marked for screen readers', panel.querySelector('.ck-current [data-role="go"]')?.getAttribute('aria-current'), 'true');
host.caret = 3;
ck.step(1);
eq('next again (from the last one)', log.pop(), 'go n5');
host.caret = 4;
ck.step(1);
eq('round the end', log.pop(), 'go n2');
host.caret = 1;
ck.step(-1);
eq('previous round the start', log.pop(), 'go n5');
ck.refresh(true);
eq('mark kept after a re-check', cur()?.startsWith('Postava'), true);
ck.open(false);
host.caret = 0;
ck.step(1);
eq('F8 with the panel closed opens it', [ck.isOpen, log.pop()], [true, 'go n2']);
p.blocks = [{ id: 'k1', type: 'scene', text: 'INT. A - DEN' }, { id: 'k2', type: 'action', text: 'x' }];
ck.refresh(true);
eq('nothing to go to: buttons disabled', [nav('next').disabled, nav('prev').disabled], [true, true]);
ck.step(1);
eq('nothing to go to: said so', summary(), 'Ve scénáři není žádný problém, na který by šlo přejít.');

// G4: after a fix from the panel F8 goes on from there – two empty lines in a row, the second not skipped.
p.blocks = [
  { id: 'q1', type: 'scene', text: 'INT. A - DEN' },
  { id: 'q2', type: 'action', text: 'a' },
  { id: 'q3', type: 'action', text: '' },
  { id: 'q4', type: 'action', text: '' },
  { id: 'q5', type: 'action', text: 'b' },
  { id: 'q7', type: 'action', text: ' c' }, // a finding further on: F8 must not jump over q4 to it
];
host.caret = 0;
ck.refresh(true);
ck.step(1);
eq('first empty line', log.pop(), 'go q3');
host.caret = 2;
panel.querySelector<HTMLButtonElement>('.ck-current [data-role="fix"]')!.click();
eq('deleted', [log.pop(), p.blocks.map((b) => b.id).join()], ['fix blank-line', 'q1,q2,q4,q5,q7']);
ck.step(1);
eq('F8 after the fix: the next empty line, not skipped', log.pop(), 'go q4');
// A double click fixes one finding only.
host.caret = 2;
ck.refresh(true);
p.blocks.splice(2, 0, { id: 'q6', type: 'action', text: '' });
ck.refresh(true);
const dbl = panel.querySelector<HTMLButtonElement>('[data-role="fix"]')!;
dbl.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
eq('second click of a double click: ignored', p.blocks.length, 6);
dbl.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
eq('a single click fixes', p.blocks.length, 5);

// Hidden findings: no fix button, F8 skips them.
host.storage = () => ({ getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
proj = 'file:hid';
p.blocks = [{ id: 'r1', type: 'scene', text: 'INT. A - DEN' }, { id: 'r2', type: 'action', text: ' a' }, { id: 'r3', type: 'action', text: ' b' }];
ck.showHidden = false;
ck.refresh(true);
panel.querySelector<HTMLButtonElement>('.ck-item [data-role="toggle"]')!.click();
ck.showHidden = true;
ck.refresh(true);
eq('hidden finding shown: no fix button', [panel.querySelectorAll('.ck-off').length, panel.querySelectorAll('.ck-off [data-role="fix"]').length, panel.querySelectorAll('[data-role="fix"]').length], [1, 0, 1]);
ck.showHidden = false;
host.caret = 0;
log.length = 0;
ck.step(1);
ck.step(1);
eq('F8 skips a hidden finding', log, ['go r3', 'go r3']);

// #245: an empty element with the caret is not listed until the caret leaves it.
p.blocks = [{ id: 't1', type: 'scene', text: 'INT. A - DEN' }, { id: 't2', type: 'action', text: 'x' }, { id: 't3', type: 'action', text: '' }];
host.caretId = 't3';
ck.refresh(true);
eq('caret in the empty element: not listed', summary(), 'Bez nálezů');
host.caretId = 't2';
ck.refresh(true);
eq('caret left it: listed', [...panel.querySelectorAll('.ck-item')].map((li) => (li as HTMLElement).dataset.fid?.split(':')[1]), ['t3']);
host.caretId = null;

// #245: a fix answered later (the host asks first): a second click meanwhile does nothing; „Zrušit“ keeps
// the finding and the focus on it; a failed fix is said; a panel closed meanwhile is not drawn.
const syncFix = host.fix;
let answer: (v: { at: number } | { error: string } | { cancelled: true }) => void = () => {};
let calls = 0;
host.fix = ((): Promise<{ at: number } | { error: string } | { cancelled: true }> => {
  calls++;
  return new Promise((res) => (answer = res));
}) as unknown as typeof host.fix;
p.blocks = [{ id: 'u1', type: 'scene', text: 'INT. A - DEN' }, { id: 'u2', type: 'action', text: ' a' }];
ck.refresh(true);
const fixU = () => panel.querySelector<HTMLButtonElement>('[data-role="fix"]')!;
fixU().focus();
fixU().click();
fixU().click();
eq('pending: a second click does nothing', calls, 1);
answer({ cancelled: true });
await settle();
eq('cancelled: finding kept, focus on its fix button', [summary(), (document.activeElement as HTMLElement | null)?.dataset.role], ['Nálezů: 1', 'fix']);
host.fix = ((): Promise<never> => Promise.reject(new Error('x'))) as unknown as typeof host.fix;
fixU().click();
await settle();
eq('a failed fix: said', summary(), 'Nálezů: 1 · Opravu se nepodařilo provést.');
host.fix = ((): Promise<{ at: number }> => new Promise((res) => (answer = res as typeof answer))) as unknown as typeof host.fix;
fixU().click();
ck.open(false);
const before245 = panel.innerHTML;
answer({ at: 1 });
await settle();
eq('closed meanwhile: not drawn again', panel.innerHTML, before245);
host.fix = syncFix;
// The empty element gone to from the list (F8) stays listed with the caret in it – to be fixed.
p.blocks = [{ id: 'v1', type: 'scene', text: 'INT. A - DEN' }, { id: 'v2', type: 'action', text: 'x' }, { id: 'v3', type: 'action', text: '' }];
host.caret = 0;
ck.open(true);
ck.step(1);
host.caretId = 'v3'; // goToBlock put the caret there
ck.refresh(true);
eq('gone to by F8: still listed with the caret in it', panel.querySelector('.ck-current')?.getAttribute('data-fid')?.split(':')[1], 'v3');
host.caretId = null;

await settle();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
