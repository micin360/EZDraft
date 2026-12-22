/**
 * Colour popover for plot lines: a 16-colour palette and a colour wheel.
 * Opens next to the clicked swatch and applies a colour immediately; clicking outside or Esc closes it.
 */
const PALETTE = [
  '#e5484d',
  '#e5734d',
  '#f5a524',
  '#f5c451',
  '#46a758',
  '#30a46c',
  '#12a594',
  '#2ec4b6',
  '#3e8ef7',
  '#3e63dd',
  '#8e4ec6',
  '#b18cf0',
  '#d6409f',
  '#e66fb3',
  '#9a9ca8',
  '#2b2d33',
];

let open: { el: HTMLElement; close(): void } | null = null;

/**
 * Options (#278): `label` its name for assistive technology; `container` where it is put (inside a modal
 * dialog – the rest of the page is inert then); `onClose` called once when it closes.
 */
export interface ColorPopOpts {
  label?: string;
  container?: HTMLElement;
  onClose?: () => void;
}

export function openColorPop(anchor: HTMLElement, current: string | undefined, onPick: (color: string) => void, opts: ColorPopOpts = {}): void {
  open?.close();

  const el = document.createElement('div');
  el.className = 'color-pop';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', opts.label ?? 'Barva dějové linky');

  const body = document.createElement('div');
  body.className = 'color-pop-body';
  const modes = document.createElement('div');
  modes.className = 'color-pop-modes';
  // Czech like the rest of the app (#308), also for screen readers (the group named, each mode its label).
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', 'Způsob výběru barvy');
  const swatchesBtn = modeButton('Vzorník');
  const wheelBtn = modeButton('Barevné kolo');
  modes.append(swatchesBtn, wheelBtn);
  el.append(modes, body);
  (opts.container ?? document.body).append(el);

  let active = current;
  const pick = (color: string) => {
    active = color;
    onPick(color);
  };

  const showSwatches = () => {
    swatchesBtn.setAttribute('aria-pressed', 'true');
    wheelBtn.setAttribute('aria-pressed', 'false');
    body.replaceChildren(palette(active, pick));
    place(el, anchor);
  };
  const showWheel = () => {
    swatchesBtn.setAttribute('aria-pressed', 'false');
    wheelBtn.setAttribute('aria-pressed', 'true');
    body.replaceChildren(wheel(active, pick));
    place(el, anchor);
  };
  swatchesBtn.addEventListener('click', showSwatches);
  wheelBtn.addEventListener('click', showWheel);
  showSwatches();

  place(el, anchor);

  const onPointerDown = (e: PointerEvent) => {
    if (!el.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const onViewport = () => close();

  function close() {
    if (open?.el !== el) return;
    open = null;
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onViewport, true);
    window.removeEventListener('resize', onViewport);
    el.remove();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
    opts.onClose?.();
  }

  open = { el, close };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onViewport, true);
  window.addEventListener('resize', onViewport);

  const selected =
    el.querySelector<HTMLElement>('.color-pop-swatch[aria-pressed="true"]') ?? el.querySelector<HTMLElement>('.color-pop-swatch');
  selected?.focus({ preventScroll: true });
}

function modeButton(label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'color-pop-mode';
  b.textContent = label;
  b.setAttribute('aria-pressed', 'false');
  return b;
}

function palette(current: string | undefined, onPick: (color: string) => void): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'color-pop-grid';
  const now = current?.toLowerCase();
  for (const color of PALETTE) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'color-pop-swatch';
    b.style.background = color;
    b.title = color.toUpperCase();
    b.setAttribute('aria-label', `Barva ${color.toUpperCase()}`);
    b.setAttribute('aria-pressed', String(color.toLowerCase() === now));
    b.addEventListener('click', () => {
      for (const s of Array.from(grid.children)) s.setAttribute('aria-pressed', String(s === b));
      onPick(color);
    });
    grid.append(b);
  }
  return grid;
}

function wheel(current: string | undefined, onPick: (color: string) => void): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'color-pop-wheelwrap';

  const [h0, s0, l0] = hexToHsl(current || '#3e63dd');
  let hue = h0;
  let sat = s0;
  let light = l0;

  const disc = document.createElement('div');
  disc.className = 'color-pop-wheel';
  disc.tabIndex = 0;
  disc.setAttribute('role', 'slider');
  disc.setAttribute('aria-label', 'Odstín a sytost');
  disc.style.background = [
    'radial-gradient(circle, #fff 0%, rgba(255, 255, 255, 0) 72%)',
    'conic-gradient(from 0deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)',
  ].join(', ');

  const thumb = document.createElement('span');
  thumb.className = 'color-pop-thumb';
  disc.append(thumb);

  const info = document.createElement('div');
  info.className = 'color-pop-wheelinfo';
  const preview = document.createElement('span');
  preview.className = 'color-pop-preview';
  const hex = document.createElement('input');
  hex.type = 'text';
  hex.className = 'color-pop-hex';
  hex.maxLength = 7;
  hex.spellcheck = false;
  hex.autocomplete = 'off';
  hex.setAttribute('aria-label', 'Kód barvy');
  info.append(preview, hex);

  const lightRow = document.createElement('label');
  lightRow.className = 'color-pop-light';
  const lightText = document.createElement('span');
  lightText.textContent = 'Světlost';
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '10';
  range.max = '90';
  range.step = '1';
  range.value = String(Math.round(light));
  range.setAttribute('aria-label', 'Světlost');
  lightRow.append(lightText, range);

  wrap.append(disc, info, lightRow);

  const color = () => hslToHex(hue, sat, light);

  const showColor = (c: string) => {
    const rad = (hue * Math.PI) / 180;
    const radius = (sat / 100) * 46;
    thumb.style.left = `${50 + Math.sin(rad) * radius}%`;
    thumb.style.top = `${50 - Math.cos(rad) * radius}%`;
    thumb.style.background = c;
    preview.style.background = c;
    disc.setAttribute('aria-valuetext', c.toUpperCase());
  };

  const paint = (apply: boolean) => {
    const c = color();
    showColor(c);
    hex.value = c.toUpperCase();
    if (apply) onPick(c);
  };

  // A typed colour code: 3 or 6 hex digits, with or without '#'.
  const applyHex = (value: string, commit: boolean): boolean => {
    const c = parseHex(value);
    if (!c) return false;
    [hue, sat, light] = hexToHsl(c);
    range.value = String(Math.round(light));
    showColor(c);
    if (commit) onPick(c);
    return true;
  };

  let dragging = false;
  const pick = (e: PointerEvent) => {
    const r = disc.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    sat = Math.round(Math.min(1, Math.hypot(dx, dy) / (r.width / 2)) * 100);
    let angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
    if (angle < 0) angle += 360;
    hue = Math.round(angle);
    paint(false);
  };

  disc.addEventListener('pointerdown', (e) => {
    dragging = true;
    disc.setPointerCapture(e.pointerId);
    disc.focus({ preventScroll: true });
    pick(e);
    e.preventDefault();
  });
  disc.addEventListener('pointermove', (e) => {
    if (dragging) pick(e);
  });
  disc.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    pick(e);
    paint(true);
  });
  disc.addEventListener('pointercancel', () => {
    dragging = false;
  });
  disc.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 3;
    if (e.key === 'ArrowLeft') hue = (hue - step + 360) % 360;
    else if (e.key === 'ArrowRight') hue = (hue + step) % 360;
    else if (e.key === 'ArrowUp') sat = Math.min(100, sat + step);
    else if (e.key === 'ArrowDown') sat = Math.max(0, sat - step);
    else return;
    e.preventDefault();
    paint(true);
  });
  range.addEventListener('input', () => {
    light = Number(range.value);
    paint(false);
  });
  range.addEventListener('change', () => {
    light = Number(range.value);
    paint(true);
  });
  hex.addEventListener('input', () => {
    const digits = hex.value.trim().replace(/^#/, '');
    applyHex(hex.value, digits.length === 6);
  });
  hex.addEventListener('change', () => {
    const c = parseHex(hex.value);
    if (c) {
      hex.value = c.toUpperCase();
      applyHex(c, true);
    } else {
      hex.value = color().toUpperCase();
    }
  });
  hex.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    hex.blur();
  });

  paint(false);
  return wrap;
}

function place(el: HTMLElement, anchor: HTMLElement): void {
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function parseHex(value: string): string | null {
  let s = value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return `#${s.toLowerCase()}`;
}

function hexToHsl(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [210, 65, 55];
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s * 100, l * 100];
}
