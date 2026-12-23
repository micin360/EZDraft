import { ElementType } from './types';
import { characterName, isOmittedHeading, parseHeading, SCENE_PREFIXES, SCENE_PREFIX_RE as PREFIX_RE, SCENE_RE } from './scenes';

export const DEFAULT_TIMES = ['DEN', 'NOC', 'RÁNO', 'VEČER', 'KONTINUÁLNÍ'];
export const DEFAULT_TRANSITIONS = ['STŘIH NA:', 'ROZETMÍVÁNÍ:', 'ZATMÍVÁNÍ.', 'PROLÍNAČKA NA:', 'CUT TO:', 'FADE OUT.'];
/** Common shots (#297, D-153) – offered with the script's own shots. */
export const DEFAULT_SHOTS = ['DETAIL', 'VELKÝ DETAIL', 'POLOCELEK', 'CELEK', 'POHLED', 'ZPĚT NA SCÉNU', 'CLOSE ON', 'ANGLE ON', 'POV', 'INSERT', 'BACK TO SCENE'];
const MAX_ITEMS = 8;

export interface Suggestions {
  /** Complete replacement texts for the element. */
  items: string[];
  /** The current text already equals a known value (don't preselect). */
  exact: boolean;
}

interface Other {
  type: ElementType;
  text: string;
}

const uniq = (arr: string[]) => [...new Set(arr.filter(Boolean))];

/**
 * Suggestions for an element being typed. `known` = character names known besides the script (the project's
 * Bible – its own characters and a season's ones in an episode, #518): offered after the script's names.
 */
export function suggestions(type: ElementType, text: string, others: Other[], known: readonly string[] = []): Suggestions {
  const up = text.toUpperCase();

  if (type === 'scene') {
    if (!SCENE_RE.test(up)) {
      const items = SCENE_PREFIXES.filter((p) => p.startsWith(up) && p !== up);
      return { items, exact: false };
    }
    const m = up.match(PREFIX_RE);
    if (!m) return { items: [], exact: false };
    const prefix = m[1];
    const rest = m[2];
    // An omitted scene's „OMITTED“ (#355) is no place to offer.
    const headings = others.filter((o) => o.type === 'scene' && !isOmittedHeading(o)).map((o) => parseHeading(o.text));
    const locs = uniq(headings.map((h) => h.location));
    const times = uniq([...DEFAULT_TIMES, ...headings.map((h) => h.time)]);
    const out: string[] = [];

    for (const l of locs) if (l.startsWith(rest) && l !== rest) out.push(`${prefix} ${l} - `);

    const d = rest.match(/^(.*\S)\s+[-–—]\s*([^-–—]*)$/);
    let exact = locs.includes(rest.trim());
    if (d) {
      const loc = d[1];
      const time = d[2];
      for (const t of times) if (t.startsWith(time) && t !== time) out.push(`${prefix} ${loc} - ${t}`);
      exact = exact || times.includes(time);
    }
    return { items: uniq(out).slice(0, MAX_ITEMS), exact };
  }

  if (type === 'character') {
    const counts = new Map<string, number>();
    for (const o of others) {
      if (o.type !== 'character') continue;
      const n = characterName(o.text);
      if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    const names = uniq([...[...counts.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]), ...known.map(characterName)]);
    const cur = up.trim();
    return {
      items: names.filter((n) => n.startsWith(cur) && n !== cur).slice(0, MAX_ITEMS),
      exact: names.includes(cur),
    };
  }

  if (type === 'transition' || type === 'shot') {
    const used = others.filter((o) => o.type === type).map((o) => o.text.trim().toUpperCase());
    const all = uniq([...(type === 'shot' ? DEFAULT_SHOTS : DEFAULT_TRANSITIONS), ...used]);
    const cur = up.trim();
    return { items: all.filter((t) => t.startsWith(cur) && t !== cur).slice(0, MAX_ITEMS), exact: all.includes(cur) };
  }

  return { items: [], exact: false };
}

/** Floating suggestion list. Works with keyboard, mouse and touch; never steals focus from the editor. */
export class SuggestPopup {
  private el: HTMLDivElement;
  private items: string[] = [];
  private active = -1;
  target: HTMLElement | null = null;

  constructor(private onPick: (target: HTMLElement, value: string) => void) {
    this.el = document.createElement('div');
    this.el.className = 'ac-popup';
    this.el.hidden = true;
    this.el.setAttribute('role', 'listbox');
    document.body.appendChild(this.el);

    const pick = (e: Event) => {
      e.preventDefault();
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (b && this.target) this.onPick(this.target, this.items[Number(b.dataset.i)]);
    };
    this.el.addEventListener('pointerdown', pick);
    this.el.addEventListener('mousedown', (e) => e.preventDefault());
    this.el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  show(target: HTMLElement, items: string[], exact: boolean, anchor: DOMRect) {
    const sameList = this.open && this.target === target && items.join('\u0000') === this.items.join('\u0000');
    this.target = target;
    this.items = items;
    if (!sameList) this.active = exact ? -1 : 0;
    this.render();
    this.el.hidden = false;
    // Position under the caret, flip above when there is no room.
    const pw = this.el.offsetWidth;
    const ph = this.el.offsetHeight;
    let left = Math.min(anchor.left, window.innerWidth - pw - 8);
    let top = anchor.bottom + 4;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, anchor.top - ph - 4);
    left = Math.max(8, left);
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  hide() {
    if (!this.el.hidden) this.el.hidden = true;
    this.target = null;
  }

  /** Returns true when the key was consumed. */
  key(e: KeyboardEvent): boolean {
    if (!this.open || !this.target) return false;
    const n = this.items.length;
    switch (e.key) {
      case 'ArrowDown':
        this.active = (this.active + 1) % n;
        this.render();
        return true;
      case 'ArrowUp':
        this.active = this.active <= 0 ? n - 1 : this.active - 1;
        this.render();
        return true;
      case 'Enter':
      case 'Tab':
        if (e.shiftKey || this.active < 0) return false;
        this.onPick(this.target, this.items[this.active]);
        return true;
      case 'Escape':
        this.hide();
        return true;
    }
    return false;
  }

  private render() {
    this.el.replaceChildren(
      ...this.items.map((it, i) => {
        const b = document.createElement('div');
        b.className = 'ac-item' + (i === this.active ? ' active' : '');
        b.dataset.i = String(i);
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(i === this.active));
        b.textContent = it.trim();
        return b;
      }),
    );
  }
}
