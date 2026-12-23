/**
 * The formatting bar (#353, D-175): bold, italic, underline, strikethrough, a highlight with its palette and
 * „Vymazat formátování“ – at the bottom of the script (default), as a bubble over the selected text, or hidden
 * (Nastavení → Psaní scénáře; a device preference). The bar only calls the editor: every change is one step of
 * its history (Zpět / Znovu, D-140). Pressing a button never takes the selection away from the script.
 *
 * The shortcuts are the editor's own (editor.ts keydown); they are listed here for the tooltips and the
 * command palette (Ctrl/⌘+K).
 */
import { displayKeys, registerCommands, withKeys } from './commands';
import type { ScriptEditor } from './editor';
import { icon } from './icons';
import { getSetting, onSetting, setSetting } from './settings';
import { HL_COLORS, STYLE_KINDS, type HlColor, type StyleKind } from './textmarks';

export interface FormatBarHost {
  editor: ScriptEditor;
  /** The scrolling script view (#editor-view): the bottom bar sits at its bottom edge. */
  mount: HTMLElement;
  /** The script page is on screen. */
  shown(): boolean;
  /** The project may be changed (not read-only). */
  canEdit(): boolean;
  /** A Mac / iPad keyboard (⌘ instead of Ctrl). */
  mac: boolean;
  /** „Vložit poznámku pod čarou“ (#359, D-177): no shortcut of its own (Ctrl+Shift+F is taken). */
  footnote?: () => unknown;
}

/** The shortcuts as written in tooltips and the registry (⌘ on a Mac – displayKeys). */
export const FORMAT_KEYS: Readonly<Record<StyleKind | 'highlight', string>> = {
  bold: 'Ctrl+B',
  italic: 'Ctrl+I',
  underline: 'Ctrl+U',
  strike: 'Ctrl+Shift+X',
  highlight: 'Ctrl+Shift+A',
};

export const FORMAT_LABELS: Readonly<Record<StyleKind, { label: string; glyph: string }>> = {
  bold: { label: 'Tučné', glyph: 'B' },
  italic: { label: 'Kurzíva', glyph: 'I' },
  underline: { label: 'Podtržení', glyph: 'U' },
  strike: { label: 'Přeškrtnutí', glyph: 'S' },
};

export type BarMode = 'bottom' | 'bubble' | 'off';

/**
 * Where the bubble goes (pure, tested): centred above the selection, below it when there is no room above,
 * always inside the window. `view.top` = the top of the script's area (#487): the bars above it are never covered.
 */
export function bubbleAt(
  sel: { left: number; top: number; bottom: number; width: number },
  bar: { w: number; h: number },
  view: { w: number; h: number; top?: number },
  gap = 8,
): { x: number; y: number } {
  const top = Math.max(0, view.top ?? 0) + gap;
  const x = Math.round(Math.min(Math.max(gap, sel.left + sel.width / 2 - bar.w / 2), Math.max(gap, view.w - bar.w - gap)));
  const above = sel.top - bar.h - gap;
  const y = Math.round(above >= top ? above : Math.min(Math.max(top, sel.bottom + gap), Math.max(top, view.h - bar.h - gap)));
  return { x, y };
}

/** Bars made (main.ts makes one): the editor's `format` event refreshes them. */
const bars = new Set<FormatBar>();
/** The selection or the formatting changed (the editor's `format` event). */
export function notifyFormat() {
  for (const b of bars) b.update();
}

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = cls;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

export class FormatBar {
  readonly el: HTMLDivElement;
  private styleBtns = new Map<StyleKind, HTMLButtonElement>();
  private hlBtn: HTMLButtonElement;
  private hlMore: HTMLButtonElement;
  private clearBtn: HTMLButtonElement;
  private fnBtn: HTMLButtonElement | null = null;
  private pal: HTMLDivElement;
  private mode: BarMode;

  constructor(private h: FormatBarHost) {
    const k = (keys: string) => displayKeys(keys, h.mac);
    this.mode = getSetting('formatBar');
    this.el = mk('div', 'fmt-bar', { role: 'toolbar', 'aria-label': 'Formátování textu' });
    this.el.hidden = true;
    // The selection stays in the script: a press on the bar never moves the focus (a keyboard user still can).
    this.el.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('button')) e.preventDefault();
    });
    for (const s of STYLE_KINDS) {
      const { label, glyph } = FORMAT_LABELS[s];
      const b = this.button(`fmt-btn fmt-${s}`, label, withKeys(label, k(FORMAT_KEYS[s])), () => h.editor.toggleFormat(s));
      b.setAttribute('aria-pressed', 'false');
      b.textContent = glyph;
      this.styleBtns.set(s, b);
      this.el.append(b);
    }
    this.hlBtn = this.button('fmt-btn fmt-hl', 'Zvýraznit', '', () => h.editor.toggleHighlight(getSetting('formatColor')));
    this.hlBtn.setAttribute('aria-pressed', 'false');
    this.hlBtn.append(icon('highlighter'), mk('span', 'fmt-swatch', { 'aria-hidden': 'true' }));
    this.hlMore = this.button('fmt-btn fmt-hl-more', 'Barva zvýraznění', 'Barva zvýraznění', () => this.openPalette(this.pal.hidden));
    this.hlMore.setAttribute('aria-haspopup', 'true');
    this.hlMore.setAttribute('aria-expanded', 'false');
    this.hlMore.append(icon('chevron-down'));
    this.pal = mk('div', 'fmt-pal', { role: 'group', 'aria-label': 'Barva zvýraznění' });
    this.pal.hidden = true;
    for (const c of HL_COLORS) {
      const b = this.button('fmt-color', c.label, c.label, () => this.pick(c.id));
      b.dataset.hl = c.id;
      b.style.setProperty('--sw', c.rgb);
      this.pal.append(b);
    }
    const none = this.button('fmt-color fmt-color-none', 'Bez zvýraznění', 'Bez zvýraznění', () => this.pick(null));
    none.textContent = '∅';
    this.pal.append(none);
    this.clearBtn = this.button('fmt-btn fmt-clear', 'Vymazat formátování', 'Vymazat formátování – tučné, kurzívu, podtržení, přeškrtnutí i zvýraznění výběru', () => h.editor.clearFormat());
    this.clearBtn.append(icon('clear-format'));
    const hl = mk('span', 'fmt-hl-group');
    hl.append(this.hlBtn, this.hlMore, this.pal);
    this.el.append(hl, this.clearBtn);
    const fn = h.footnote;
    if (fn) {
      this.fnBtn = this.button('fmt-btn fmt-fn', 'Vložit poznámku pod čarou', 'Vložit poznámku pod čarou za znak před kurzorem', () => fn());
      this.fnBtn.append(icon('footnote'));
      this.el.append(this.fnBtn);
    }
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.pal.hidden) {
        e.preventDefault();
        e.stopPropagation();
        this.openPalette(false);
        this.hlMore.focus();
      }
    });
    // The palette's colours from the keyboard (#487, #432): arrows move between them (round), Home / End to the ends.
    this.pal.addEventListener('keydown', (e) => {
      const all = Array.from(this.pal.querySelectorAll<HTMLButtonElement>('button'));
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      const to = ({ ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 } as Record<string, number | undefined>)[e.key];
      if (to === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      all[(to + all.length) % all.length].focus();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.pal.hidden && !this.el.contains(e.target as Node)) this.openPalette(false);
    });
    h.mount.append(this.el);
    onSetting('formatBar', (v) => {
      this.mode = v;
      this.update();
    });
    onSetting('formatColor', () => this.update());
    // The bubble follows the selection when the page scrolls or the window changes.
    const follow = () => {
      if (this.mode === 'bubble' && !this.el.hidden) this.update();
    };
    h.mount.addEventListener('scroll', follow, { passive: true });
    window.addEventListener('resize', follow);
    bars.add(this);
    this.registerCommands();
    this.update();
  }

  private button(cls: string, aria: string, title: string, run: () => unknown): HTMLButtonElement {
    const b = mk('button', `btn ${cls}`, { type: 'button', 'aria-label': aria });
    if (title) b.title = title;
    b.addEventListener('click', () => {
      run();
      this.update();
    });
    return b;
  }

  private openPalette(open: boolean) {
    this.pal.hidden = !open;
    this.hlMore.setAttribute('aria-expanded', String(open));
    // From the keyboard (the focus is on the bar): into the palette. A click leaves the focus in the script.
    if (open && this.el.contains(document.activeElement)) (this.pal.querySelector<HTMLButtonElement>(`[data-hl="${getSetting('formatColor')}"]`) ?? this.pal.querySelector('button'))?.focus();
  }

  /** A colour of the palette: remembered as the one Ctrl/⌘+Shift+A uses, and put on the selection. */
  private pick(c: HlColor | null) {
    const kb = this.pal.contains(document.activeElement);
    if (c) setSetting('formatColor', c);
    this.h.editor.setHighlight(c);
    this.openPalette(false);
    if (kb) this.hlMore.focus();
  }

  /** Shows the bar as the setting, the view and the selection say; its buttons as the selection is formatted. */
  update() {
    const st = this.h.shown() ? this.h.editor.formatState() : null;
    const can = !!st && this.h.canEdit();
    const color = getSetting('formatColor');
    const keys = displayKeys(FORMAT_KEYS.highlight, this.h.mac);
    this.hlBtn.title = withKeys(`Zvýraznit – ${HL_COLORS.find((x) => x.id === color)?.label.toLowerCase() ?? ''}`, keys);
    this.hlBtn.style.setProperty('--sw', HL_COLORS.find((x) => x.id === color)?.rgb ?? '');
    for (const [s, b] of this.styleBtns) {
      b.setAttribute('aria-pressed', String(!!st?.on[s]));
      b.disabled = !can;
    }
    this.hlBtn.setAttribute('aria-pressed', String(!!st?.highlight));
    for (const b of [this.hlBtn, this.hlMore, this.clearBtn, this.fnBtn]) if (b) b.disabled = !can;
    for (const b of Array.from(this.pal.querySelectorAll<HTMLButtonElement>('button'))) b.setAttribute('aria-pressed', String((b.dataset.hl ?? null) === (st?.highlight ?? null) && !!b.dataset.hl));
    this.el.classList.toggle('bottom', this.mode === 'bottom');
    this.el.classList.toggle('bubble', this.mode === 'bubble');
    if (this.mode === 'off' || !this.h.shown()) return this.hide();
    if (this.mode === 'bottom') {
      this.el.hidden = false;
      this.el.style.removeProperty('left');
      this.el.style.removeProperty('top');
      return;
    }
    // The bubble: only over a selection one may format (a palette being chosen from keeps it).
    const rect = can && st?.range ? selectionRect(this.h.editor) : null;
    if (!rect) {
      if (!this.el.contains(document.activeElement)) this.hide();
      return;
    }
    this.el.hidden = false;
    const p = bubbleAt(rect, { w: this.el.offsetWidth, h: this.el.offsetHeight }, { w: window.innerWidth, h: window.innerHeight, top: this.h.mount.getBoundingClientRect().top });
    this.el.style.left = `${p.x}px`;
    this.el.style.top = `${p.y}px`;
  }

  private hide() {
    this.el.hidden = true;
    this.openPalette(false);
  }

  private registerCommands() {
    const when = { script: true, write: true } as const;
    const ed = this.h.editor;
    registerCommands([
      ...STYLE_KINDS.map((s) => ({
        id: `format.${s}`,
        label: FORMAT_LABELS[s].label,
        group: 'Formát',
        keys: FORMAT_KEYS[s],
        keywords: 'formátování písmo bold italic underline strikethrough',
        when,
        run: () => ed.toggleFormat(s),
      })),
      { id: 'format.highlight', label: 'Zvýraznit text', group: 'Formát', keys: FORMAT_KEYS.highlight, keywords: 'zvýraznění barva highlight marker', when, run: () => ed.toggleHighlight(getSetting('formatColor')) },
      { id: 'format.clear', label: 'Vymazat formátování', group: 'Formát', keywords: 'zrušit formát clear formatting', when, run: () => ed.clearFormat() },
    ]);
    const fn = this.h.footnote;
    if (fn) registerCommands([{ id: 'footnote.insert', label: 'Vložit poznámku pod čarou', group: 'Formát', keywords: 'poznámka pod čarou footnote číslo vysvětlivka', when, run: () => void fn() }]);
  }
}

/** The box of the script's selection on screen (null = none, or not in the script). */
function selectionRect(editor: ScriptEditor): DOMRect | null {
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  if (!editor.root.contains(r.commonAncestorContainer)) return null;
  const box = r.getBoundingClientRect();
  return box.width || box.height ? box : null;
}
