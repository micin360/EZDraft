// #712 (D-253): how much of the top bar is shown goes by the room in it, not by the window's width. Real widths are measured in
// a browser (the PR); here the sizes are given: the decision, what it depends on and when it is made.
import { settle } from './dom-setup';
import { readProjectFile, readStyle, stripComments } from './css-util';

const heard: { el: Element; fn: () => void }[] = [];
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  constructor(private fn: () => void) {}
  observe(el: Element) {
    heard.push({ el, fn: this.fn });
  }
};
const { applyBar, barLevel, fitBar, measureBar, STATE_ROOM } = await import('../src/barroom');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- the decision
{
  const s = { narrow: false, end: 350, home: 90, homeIcon: 32, names: 900, active: 420, icons: 338 };
  const at = (width: number, o: Partial<typeof s> = {}) => barLevel({ ...s, ...o, width });
  const start = 90 + STATE_ROOM;
  eq('names only when both sides beside the middle hold what is in them', [at(900 + 700), at(900 + 699)], ['names', 'active']);
  eq('… the wider side decides', [at(900 + 2 * start, { end: 10 }), at(900 + 2 * start - 1, { end: 10 })], ['names', 'active']);
  eq('less room: the active name, icons, a row of its own', [at(420 + start + 350), at(420 + start + 349), at(338 + 32 + STATE_ROOM + 350), at(338 + 32 + STATE_ROOM + 349)], ['active', 'icons', 'icons', 'row']);
  eq('a phone or a narrow window: always a row of its own, as the styles have it', at(5000, { narrow: true }), 'row');
  const order = ['row', 'icons', 'active', 'names'];
  const seen = Array.from({ length: 1200 }, (_, i) => order.indexOf(at(700 + i)));
  eq('more room never shows less', seen.every((x, i) => !i || x >= seen[i - 1]), true);
}

// ---- the real bar of index.html
const html = readProjectFile('index.html');
const from = html.indexOf('<div id="global-bar"');
document.body.innerHTML = html.slice(from, html.indexOf('<div id="context-bar"'));
const bar = document.getElementById('global-bar')!;
const $ = <T extends HTMLElement>(s: string) => bar.querySelector<T>(s)!;
eq('until it is measured the bar is the short one', bar.className, 'bar bar-global ws-compact');

let barWidth = 1600;
let endWidth = 350;
let people = 0;
let measured = 0;
const buttons = [...bar.querySelectorAll<HTMLElement>('.ws-switch .btn')];
Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => barWidth });
const wide = (el: Element, w: () => number) => (el.getBoundingClientRect = () => ({ width: w() }) as DOMRect);
const peopleWidth = () => (people ? 6 + people * 26 : 0);
wide($('.bar-end'), () => endWidth + peopleWidth());
wide($('#presence'), peopleWidth);
for (const b of buttons) Object.defineProperty(b.querySelector('.ws-label')!, 'scrollWidth', { configurable: true, get: () => (measured++, b === buttons[2] ? 80 : 59) });
const say = (id: string, text: string, hidden = false) => {
  const el = document.getElementById(id)!;
  el.textContent = text;
  el.hidden = hidden;
};
const frame = async () => {
  await settle();
  await new Promise((r) => setTimeout(r, 40));
};
{
  const a = measureBar(bar)!;
  barWidth = 0;
  eq('hidden (Projekty are shown): not measured', measureBar(bar), null);
  barWidth = 1600;
  say('doc-name', 'Poslední vlak do Horní Dolní a zase zpátky');
  say('save-status', '⚠ Neuloženo: v tomto zařízení není místo');
  say('sync-status', '⚠ Neodesláno');
  bar.classList.add('sync-refused');
  eq('the project’s name, its state and a refused delivery change nothing', measureBar(bar), a);
  bar.classList.remove('sync-refused');
  const levels = (['row', 'names', 'icons'] as const).map((l) => {
    applyBar(bar, { ...a, width: l === 'row' ? 0 : l === 'names' ? 9999 : a.icons + a.homeIcon + STATE_ROOM + a.end });
    return [bar.className, JSON.stringify(measureBar(bar)) === JSON.stringify(a)];
  });
  const rows = [9999, 0].map((width) => (applyBar(bar, { ...a, width }), document.documentElement.style.getPropertyValue('--bar-rows')));
  eq('the chat is told about the second row, the tools have their column', [rows, bar.style.getPropertyValue('--bar-end')], [['1', '2'], `${a.end}px`]);
  eq('… nor what the bar shows just now (it never swings)', levels, [
    ['bar bar-global ws-compact ws-icons ws-row', true],
    ['bar bar-global', true],
    ['bar bar-global ws-compact ws-icons', true],
  ]);
  say('cloud-status', '👥 Sdíleno živě');
  const alone = measureBar(bar)!;
  const with3 = [1, 2, 3].map((n) => {
    people = n;
    $('#presence').hidden = false;
    return measureBar(bar)!.end - alone.end;
  });
  people = 5;
  eq('shared: a place for three colleagues is kept, a colleague coming changes nothing', [alone.end > a.end, with3.every((d) => Math.abs(d) <= 4)], [true, true]);
  eq('… more of them get what they need', measureBar(bar)!.end, endWidth + 6 + 5 * 26);
  people = 0;
  $('#presence').hidden = true;
  say('cloud-status', '', true);
  buttons[9].hidden = true;
  eq('with the active name only the longest one counts – another workspace opened moves nothing', a.active - a.icons, 80 + 1 + 28 - a.homeIcon);
  eq('a hidden workspace takes no room', measureBar(bar)!.names < a.names, true);
  buttons[9].hidden = false;
}

// ---- when it is measured
{
  const need = measureBar(bar)!;
  barWidth = need.names + 2 * Math.max(need.home + STATE_ROOM, need.end);
  fitBar(bar);
  await frame();
  eq('the names fit: shown', bar.className, 'bar bar-global');
  eq('watched: the bar and the tools at its end', heard.map((h) => h.el === bar || h.el === $('.bar-end')), [true, true]);
  barWidth--;
  heard[0].fn();
  eq('the window one pixel narrower: icons at once, before the picture', bar.className, 'bar bar-global ws-compact');
  barWidth++;
  heard[0].fn();
  eq('… wider: the names again', bar.className, 'bar bar-global');
  measured = 0;
  for (let i = 0; i < 5; i++) {
    say('doc-name', `Název ${i}`);
    say('save-status', `✓ Uloženo ${i}`);
    say('sync-status', i % 2 ? '⏳ Odesílám 1 změnu…' : '', !(i % 2));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    document.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
  }
  eq('writing, saving and renaming measure nothing', measured, 0);
  say('cloud-status', '👥 Sdíleno živě');
  await frame();
  eq('shared now: measured again, there is no room for the names', [measured > 0, bar.className], [true, 'bar bar-global ws-compact']);
  say('cloud-status', '', true);
  await frame();
  eq('… not shared any more: the names', bar.className, 'bar bar-global');
  barWidth -= 40;
  heard[0].fn();
  buttons[9].hidden = true;
  await frame();
  eq('a workspace hidden: the other names fit', bar.className, 'bar bar-global');
}

// ---- the styles
{
  const css = stripComments(['layout.css', 'cloud.css', 'narrow.css'].map(readStyle).join('\n'));
  const rule = (sel: string) => {
    const at = css.indexOf(`\n${sel} {`);
    return at < 0 ? '' : css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\s+/g, ' ').trim();
  };
  eq('the tools at the end always have a column wide enough', rule('.bar-global').includes('grid-template-columns: minmax(0, 1fr) auto minmax(var(--bar-end, max-content), 1fr);'), true);
  eq('… and are as wide as what is in them, also when that has just grown', /@media \(min-width: 961px\) \{\s*\.bar \.bar-end \{\s*width: max-content;/.test(css), true);
  eq('no width of the window decides about the names', /max-width: 1440px/.test(css), false);
  const btn = css.match(/\n\.btn \{[^}]*\}/g)!.join(' ').replace(/\s+/g, ' ');
  eq('what stands beside a name in its button is as measured (barroom.ts: 28 = 2 × 10 + 2 × 1 + 6)', ['padding: 0 10px;', 'border: 1px solid', 'gap: 6px;'].map((x) => btn.includes(x)), [true, true, true]);
  const home = $('.bar-start > .btn');
  eq('every workspace and „Projekty“ have a tooltip and a name', [buttons.every((b) => b.title && b.querySelector('.ws-label')!.textContent!.trim()), home.title, home.getAttribute('aria-label')], [true, 'Projekty – úvodní stránka', 'Projekty – úvodní stránka']);
  // Clipped, never `display: none`: a screen reader still reads the name
  const clipped = 'position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap;';
  const icons = ["\n.ws-compact .ws-switch .btn:not([aria-pressed='true'])", "\n.ws-icons .ws-switch .btn[aria-pressed='true']", '\n.ws-icons:not(.ws-row) .bar-start > .btn'].map((x) => x.trim());
  eq('without room only the icon is seen, the name stays for a screen reader', icons.map((x) => rule(`${x} .ws-label`)), [clipped, clipped, clipped]);
  eq('… and the button is as small as the icon', icons.map((x) => rule(x).startsWith('padding: 0;')), [true, true, true]);
  eq('a row of its own', [rule('.bar-global.ws-row'), rule('.ws-row .ws-switch')], ["grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'start end' 'switch switch'; padding-bottom: 4px;", 'grid-area: switch; justify-self: center;']);
  eq('„Projekty“ is never squeezed; the name and the states get shorter with an ellipsis', [/@media \(min-width: 961px\) \{\s*\.bar \.bar-start > \.btn \{\s*flex: none;/.test(css), rule('.doc-id > *')], [true, 'flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;']);
  eq('the bar is watched from the start', readProjectFile('src/main.ts').includes("\nfitBar($('#global-bar'));\n"), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
