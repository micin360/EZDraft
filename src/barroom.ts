/**
 * How much the global bar shows (#712, D-253): the workspaces with their names, the active one's name only, icons, or the
 * switcher in a row of its own – by the room there is, never by the window's width alone. The styles are in narrow.css.
 *
 * Decided only by what doesn't change while writing: the bar's width, the tools at its end, the names of the workspaces. The
 * project's name, the save state and a refused delivery (#706) get a fixed room and shorten in it; for colleagues a place is
 * kept as soon as the project is shared. So nothing is measured at a key press and the bar doesn't jump.
 */
export type BarLevel = 'names' | 'active' | 'icons' | 'row';

export interface BarSizes {
  /** The bar without its padding and gaps. */
  width: number;
  /** The tools at the end, with the place kept for colleagues. */
  end: number;
  /** „Projekty“ with its word / its icon only. */
  home: number;
  homeIcon: number;
  /** The switcher: all names / the longest name only / icons. */
  names: number;
  active: number;
  icons: number;
}

/** Room for the project's name and its state: „Zkusit znovu“ and „Co s tím?“ fit in it whole (#706). */
export const STATE_ROOM = 180;

export function barLevel(s: BarSizes): BarLevel {
  const start = s.home + STATE_ROOM;
  // With the names the switcher stays in the middle: the sides are equally wide.
  if (s.names + 2 * Math.max(start, s.end) <= s.width) return 'names';
  if (s.active + start + s.end <= s.width) return 'active';
  if (s.icons + s.homeIcon + STATE_ROOM + s.end <= s.width) return 'icons';
  return 'row';
}

/** A place for this many colleagues (32 px, overlapping by 6) is kept while the project is shared. */
const PEOPLE = 3;
const peopleRoom = (n: number) => n * 26;
/** Beside a name in its button: padding, border and the gap after the icon (layout.css). */
const BESIDE_NAME = 28;
const GAP = 2;

export function measureBar(bar: HTMLElement): BarSizes | null {
  const part = (s: string) => bar.querySelector<HTMLElement>(s);
  const [end, home, nav] = [part('.bar-end'), part('.bar-start > .btn'), part('.ws-switch')];
  if (!end || !home || !nav || !bar.clientWidth) return null; // (hidden)
  const w = (el: Element) => Math.ceil(el.getBoundingClientRect().width);
  const css = getComputedStyle(bar);
  const px = (v: string) => parseFloat(v) || 0;
  const min = px(getComputedStyle(home).minWidth);
  // An icon's size and the names are known whether they are shown or not (a hidden one is clipped, not gone).
  const icon = w(home.querySelector('svg') ?? home);
  const named = (text: number) => Math.max(min, icon + text + BESIDE_NAME);
  const shown = [...nav.querySelectorAll<HTMLElement>('.btn')].filter((b) => !b.hidden);
  const texts = shown.map((b) => (b.querySelector('.ws-label')?.scrollWidth ?? 0) + 1);
  const gaps = Math.max(0, shown.length - 1) * GAP;
  const icons = shown.length * min + gaps;
  const people = part('#presence');
  const there = people && !people.hidden ? w(people) : 0;
  const shared = there > 0 || part('#cloud-status')?.hidden === false;
  return {
    width: bar.clientWidth - px(css.paddingLeft) - px(css.paddingRight) - 2 * px(css.columnGap),
    end: w(end) + (shared ? Math.max(0, peopleRoom(PEOPLE) - there) + (there ? 0 : px(css.columnGap)) : 0),
    home: named(textWidth(home) + 1),
    homeIcon: min,
    names: texts.reduce((sum, t) => sum + named(t), gaps),
    active: icons - min + Math.max(min, ...texts.map(named)),
    icons,
  };
}

/** The word of „Projekty“ (also while only its icon is shown). */
let homeText = 0;
function textWidth(home: HTMLElement): number {
  const r = document.createRange();
  const text = [...home.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
  if (!text) return homeText;
  r.selectNodeContents(text);
  const now = r.getBoundingClientRect().width;
  if (now) homeText = Math.ceil(now);
  return homeText;
}

const CLASSES: Record<BarLevel, string[]> = { names: [], active: ['ws-compact'], icons: ['ws-compact', 'ws-icons'], row: ['ws-compact', 'ws-icons', 'ws-row'] };

export function applyBar(bar: HTMLElement, s: BarSizes): BarLevel {
  const level = barLevel(s);
  for (const c of CLASSES.row) bar.classList.toggle(c, CLASSES[level].includes(c));
  // Its column is that wide even without the colleagues: the switcher doesn't move when one comes.
  bar.style.setProperty('--bar-end', `${s.end}px`);
  document.documentElement.style.setProperty('--bar-rows', level === 'row' ? '2' : '1'); // (the chat is under the bar)
  return level;
}

export function fitBar(bar: HTMLElement): void {
  const fit = () => {
    const s = measureBar(bar);
    if (s) applyBar(bar, s);
  };
  let raf = 0;
  const later = () => {
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      fit();
    });
  };
  // Told after the layout and before the picture: nothing is seen overlapping, not even while the window is resized.
  if (typeof ResizeObserver !== 'undefined') {
    const o = new ResizeObserver(fit);
    for (const el of [bar, bar.querySelector('.bar-end')]) if (el) o.observe(el);
  }
  // A workspace hidden, sharing turned on or off.
  const o = new MutationObserver(later);
  const nav = bar.querySelector('.ws-switch');
  if (nav) o.observe(nav, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  const cloud = bar.querySelector('#cloud-status');
  if (cloud) o.observe(cloud, { attributes: true, attributeFilter: ['hidden'] });
  void document.fonts?.ready.then(later);
  fit();
}
