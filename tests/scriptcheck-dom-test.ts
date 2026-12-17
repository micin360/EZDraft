// The panel „Kontrola scénáře“ in a DOM (#180, D-123): groups and counts, a click jumps to the block or
// the Bible, „Ignorovat“ / „Vrátit“ on this device only, focus kept, re-check after a change, Esc closes.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
const { ScriptCheckPanel, RECHECK_MS } = await import('../src/scriptcheckview');
const { IGNORED_KEY } = await import('../src/scriptcheck');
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
eq('focus stays in the list', (document.activeElement as HTMLElement | null)?.closest('.ck-item') !== null, true);
const show = panel.querySelector<HTMLInputElement>('[data-role="show-hidden"]')!;
show.checked = true;
show.dispatchEvent(new Event('change'));
eq('show hidden: back, marked, with „Vrátit“', [items().length, panel.querySelectorAll('.ck-off').length, panel.querySelector('.ck-off [data-role="toggle"]')?.textContent], [3, 1, 'Vrátit']);
eq('focus kept on the checkbox', (document.activeElement as HTMLElement | null)?.dataset.role, 'show-hidden');
(panel.querySelector('.ck-off [data-role="toggle"]') as HTMLButtonElement).click();
eq('returned', [panel.querySelectorAll('.ck-off').length, summary()], [0, 'Nálezů: 3']);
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

// Empty
p.blocks = [];
p.bible.entities = [];
ck.open(true);
eq('nothing to report', [summary(), panel.querySelector('.sn-empty')?.textContent?.startsWith('Ve scénáři není nic')], ['Bez nálezů', true]);
// Storage blocked: still works.
host.storage = () => null as never;
proj = 'file:c';
ck.refresh(true);
eq('no storage: still drawn', summary(), 'Bez nálezů');

await settle();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
