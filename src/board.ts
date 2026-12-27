import { SceneInfo } from './scenes';
import { PlotLine } from './types';
import { enableSortable, isSorting } from './sortable';
import { announce } from './announce';
import { showContextMenu, type MenuItem } from './contextmenu';
import { revealMenu, showFound } from './navigate';
import { icon } from './icons';
import { openColorPop } from './colorpop';
import { composingIn, fieldPlace, followProject, movedCaret } from './livefield';
import { arrange } from './sameparts';

/** Board layout: 5 cards + 6 "+" slots per row. */
const MAX_COLS = 5;
/** The measured card width at A4 / 100 % zoom – the cards never grow beyond it. */
const CARD_MAX = 148.375;
/** Cards never get narrower than this – below it a row drops to fewer cards. */
const CARD_MIN = 120;
/** One insert slot (5px) plus the gap before it (4px): the space a leading slot takes. */
const SLOT_LEAD = 9;

export interface BoardEvents {
  open(id: string): void;
  /** Moves scene `id` next to scene `targetId`: behind it (`after`) or in front (ids, never places – #575). */
  move(id: string, targetId: string, after: boolean): void;
  synopsis(id: string, text: string): void;
  color(id: string, color: string | undefined): void;
  renamePlotLine(id: string, name: string): void;
  /** Adds a new (empty-named) plot line and returns its id. */
  addPlotLine(): string;
  /** Inserts a new scene in front of scene `beforeId` (null = at the end). */
  insert(beforeId: string | null): void;
  /** Deletes a story line (asks where its cards and scenes go, from `anchor`; D-132). */
  removePlotLine(id: string, anchor: HTMLElement): void;
  /** Changes the colour of a plot line (the scenes pick it up through their colour id). */
  setPlotLineColor(id: string, color: string): void;
  /** A line's menu items beyond the legend's own (where else to show it, #193); none = no menu. */
  lineMenu?(id: string): MenuItem[];
  remove(id: string): void;
  /** The project can only be read now: deleting is offered as unavailable. */
  readOnly?(): boolean;
}

/** What had the focus on the board, by what survives a redraw; the caret with the direction of its selection (#679). */
interface BoardFocus {
  scene?: string;
  sel: string;
  caret?: [start: number, end: number, dir: 'forward' | 'backward' | 'none' | undefined];
}

/** Beat board – one index card per scene with synopsis and plot-line colour tags. */
export class Board {
  /**
   * The scenes and lines that came during a drag (#575) or an unfinished composition (#679): drawn when it ends – the
   * cards being dragged keep their places, the field being composed in stays.
   */
  private waiting: { scenes: SceneInfo[]; plot: PlotLine[] } | null = null;
  private legend: HTMLElement;
  private grid: HTMLElement;
  /** A change of the lines done here, with „Zpět“ (it is a step of the Beat Board's history, D-132). */
  private notice: HTMLElement;
  private noticeTimer = 0;
  private scenes: SceneInfo[] = [];
  private plot: PlotLine[] = [];
  /** Cards per row in the current layout; the row-break insert slots depend on it. */
  private cols = 1;

  /** What the shown cards and legend say (see `update`); kept current while the user types in them. */
  private shownSig = '';
  /**
   * The page may differ from what `shownSig` says: a card dragged that the app may have refused to move, a line's
   * name typed that it refused. The next update draws, whatever came (#773).
   */
  private stale = false;
  /** The scene of the script's caret (see `follow`). */
  private current: string | null = null;

  constructor(private host: HTMLElement, private ev: BoardEvents) {
    host.innerHTML = `
      <div class="board-legend" aria-label="Dějové linky"></div>
      <div class="board-notice" role="group" aria-label="Hlášení" hidden><span></span><button type="button" class="btn small-btn">Zpět</button></div>
      <div class="board-grid"></div>`;
    this.legend = host.querySelector('.board-legend')!;
    this.notice = host.querySelector('.board-notice')!;
    this.grid = host.querySelector('.board-grid')!;
    // The cards keep one width in every row – a lone card on the last row must not stretch.
    // When the column count changes, the extra "+" slots at the row breaks must be rebuilt.
    new ResizeObserver(() => {
      const before = this.cols;
      this.updateLayout();
      // Only a different number of cards per row changes the "+" slots at the row breaks.
      // During a drag: after it, with what came meanwhile (#575).
      if (this.cols !== before && this.scenes.length && !(isSorting(this.grid) && this.waiting)) {
        const n = this.newest();
        this.stale = true; // (also when it has to wait for a composition)
        this.render(n.scenes, n.plot);
      }
      // Border-box: the centring padding changes the content box, not the space available.
    }).observe(this.grid, { box: 'border-box' });

    // Pressing anywhere on the board outside a synopsis drops the textarea focus right away
    // (clicking a plain div would otherwise leave the caret in the field).
    this.grid.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('textarea')) return;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && this.grid.contains(active)) active.blur();
    });

    this.grid.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const add = t.closest<HTMLElement>('.card-add');
      if (add) {
        this.ev.insert(this.scenes[Number(add.dataset.before)]?.id ?? null);
        return;
      }
      const card = t.closest<HTMLElement>('.card');
      if (!card) return;
      const idx = Number(card.dataset.index);
      const scene = this.scenes[idx];
      if (!scene) return;
      const chip = t.closest<HTMLElement>('.chip');
      if (chip) {
        const c = chip.dataset.plot;
        this.ev.color(scene.id, scene.color === c ? undefined : c);
      } else if (t.closest('.card-title') && (e as MouseEvent).detail === 0) {
        // Keyboard activation (Enter/Space) still opens; a mouse click does not – double-click does.
        this.ev.open(scene.id);
      } else if (t.closest('.left')) {
        if (idx > 0) this.moveTo(idx, idx - 1);
      } else if (t.closest('.right')) {
        if (idx < this.scenes.length - 1) this.moveTo(idx, idx + 1);
      }
    });

    this.grid.addEventListener('dblclick', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('textarea, input, .card-add')) return;
      const card = t.closest<HTMLElement>('.card');
      if (!card) return;
      const scene = this.scenes[Number(card.dataset.index)];
      if (scene) this.ev.open(scene.id);
    });

    // (After the field's own listeners: what was composed is saved first.)
    host.addEventListener('compositionend', () => {
      const w = this.waiting;
      if (!w || isSorting(this.grid)) return;
      this.waiting = null;
      this.update(w.scenes, w.plot);
    });

    // A line's menu (right click, the menu key): where else it is shown, its scenes and cards (#193).
    // Shift + right click: the browser's own menu of the name's field (D-129).
    this.legend.addEventListener('contextmenu', (e) => {
      if (e.shiftKey) return;
      const item = (e.target as HTMLElement).closest<HTMLElement>('.legend-item');
      const id = item?.querySelector<HTMLElement>('[data-plot]')?.dataset.plot;
      const items = id ? (this.ev.lineMenu?.(id) ?? []) : [];
      if (!item || !items.length) return;
      e.preventDefault();
      const name = item.querySelector('input')?.value || 'Linka';
      const r = item.getBoundingClientRect();
      // The menu key gives no pointer position: under the line then.
      const x = e.clientX || r.left;
      const y = e.clientY || r.bottom + 4;
      showContextMenu(x, y, items, { label: `Linka ${name}`, fallbackFocus: item.querySelector('input') ?? undefined });
    });

    this.legend.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const sw = t.closest<HTMLElement>('.swatch');
      if (sw?.dataset.plot) {
        const line = this.plot.find((p) => p.id === sw.dataset.plot);
        if (line) openColorPop(sw, line.color, (color) => this.ev.setPlotLineColor(line.id, color));
        return;
      }
      const del = t.closest<HTMLElement>('.legend-del');
      if (del) {
        if (del.dataset.plot && !(del as HTMLButtonElement).disabled) this.ev.removePlotLine(del.dataset.plot, del);
        return;
      }
      if (!t.closest('.legend-add')) return;
      const id = this.ev.addPlotLine();
      this.focusPlotLine(id);
    });

    enableSortable(this.grid, {
      item: '.card',
      handle: '.drag-handle',
      ignore: 'textarea, input, .chip, .card-ins, .reorder-h button',
      layout: 'grid',
      scroller: host,
      onStart: () => void (this.stale = true),
      onDrop: (from, to) => this.moveTo(from, to),
      onEnd: () => {
        const w = this.waiting;
        this.waiting = null;
        if (w) this.update(w.scenes, w.plot);
        // Refused or brought back: the card where it was, with the „+“ slots around it.
        else if (this.stale) this.render(this.scenes, this.plot);
      },
      onPress: (pos, x, y) => this.openMenu(pos, x, y),
    });

    this.grid.addEventListener('contextmenu', (e) => {
      const t = e.target as HTMLElement;
      const card = t.closest<HTMLElement>('.card');
      // Keep the native menu (copy/paste) inside the synopsis.
      if (!card || t.closest('textarea, input, .card-add') || isSorting(this.grid) || (e as PointerEvent).pointerType === 'touch') return;
      e.preventDefault();
      this.openMenu(Number(card.dataset.index), e.clientX, e.clientY);
    });
  }

  /**
   * A change of the lines made here (D-132): said for screen readers too, with „Zpět“ – the step is in the
   * Beat Board's history, which ↶ on the Nástěnka (the script's history) doesn't reach. Gone after 8 s.
   */
  lineNotice(text: string, undo?: () => void) {
    clearTimeout(this.noticeTimer);
    this.notice.querySelector('span')!.textContent = text;
    announce(text);
    const b = this.notice.querySelector('button')!;
    b.hidden = !undo;
    b.onclick = () => {
      this.notice.hidden = true;
      undo?.();
    };
    this.notice.hidden = false;
    // Never taken away from under the focus (a keyboard user on „Zpět“) – but gone soon after it leaves.
    const hide = () => {
      if (this.notice.contains(document.activeElement)) this.noticeTimer = window.setTimeout(hide, 2000);
      else this.notice.hidden = true;
    };
    this.noticeTimer = window.setTimeout(hide, undo ? 8000 : 4000);
  }

  /** A card moved from one place to another among the cards drawn: said by the scenes' ids (#575). */
  private moveTo(from: number, to: number) {
    const s = this.scenes[from];
    const t = this.scenes[to];
    if (s && t && s !== t) this.ev.move(s.id, t.id, to > from);
  }

  private openMenu(index: number, x: number, y: number) {
    const s = this.scenes[index];
    if (!s) return;
    showContextMenu(x, y, [
      { label: 'Otevřít v editoru', action: () => this.ev.open(s.id) },
      ...revealMenu({ kind: 'scene', id: s.id }, ['board', 'editor']),
      { separator: true, label: '' },
      { label: 'Smazat scénu', danger: true, disabled: this.ev.readOnly?.() ?? false, action: () => this.ev.remove(s.id) },
    ]);
  }

  /**
   * One card width for every row. A full row holds N cards, N+1 insert slots (5px) – one before
   * each card and one after the last card – and 2N column gaps (4px): N * (card + 13) + 5.
   * The board column is one card wider than the editor paper, centred in the view. The cards keep
   * their measured width, so a full row leaves half a card of empty space on each side; only when
   * the window is narrower than the column does the column shrink to the available width.
   * The zero-height break element after each trailing slot forces the next row to start with its
   * own slot even though the wider column has room for it.
   */
  private updateLayout(): number {
    const w = this.grid.clientWidth;
    if (!w) return this.cols; // hidden view – the ResizeObserver fires once it is shown
    // The column is the paper plus one card width; the cards themselves stay paper-wide.
    const column = Math.min(this.paperWidth() + CARD_MAX, w);
    // As many cards as fit in the column, at most 5; each card then grows up to CARD_MAX.
    const cols = Math.max(1, Math.min(MAX_COLS, Math.floor((column - 5) / (CARD_MIN + 13))));
    const cardW = Math.min(CARD_MAX, (column - 5) / cols - 13);
    const rowW = cols * (cardW + 13) + 5;
    // The cards keep the paper width inside the wider column: every row starts at the same
    // offset (the row-leading slot's margin), so a full row leaves equal empty space on both sides.
    const offset = Math.max(0, (column - rowW) / 2);
    const pad = Math.max(0, (w - column) / 2);
    this.grid.style.setProperty('--board-card-w', `${cardW}px`);
    // Every row starts at the same offset inside the wider column (the cards stay paper-wide).
    this.grid.style.setProperty('--board-row-offset', `${offset}px`);
    // The padding narrows the grid to the column (the cards live in it) and centres it.
    this.grid.style.paddingInline = `${pad}px`;
    // The legend lines up with the card edges, not with the wider empty column.
    this.legend.style.paddingInline = `${pad + offset + SLOT_LEAD}px`;
    this.cols = cols;
    return cols;
  }

  /** Width of the editor paper in window pixels – the board keeps the same column. */
  private paperWidth(): number {
    const cs = getComputedStyle(document.body);
    const raw = cs.getPropertyValue('--page-w').trim() || '8.5in';
    const n = parseFloat(raw) || 8.5;
    const unit = raw.replace(/^[-\d.]+/, '');
    // CSS reference pixel: 1in = 96px, 1pt = 96/72px.
    const page = unit === 'px' ? n : unit === 'pt' ? (n * 96) / 72 : n * 96;
    const wrap = document.getElementById('paper-wrap');
    const zoom = wrap ? parseFloat(getComputedStyle(wrap).getPropertyValue('--zoom')) || 1 : 1;
    return page * zoom;
  }

  /** Focuses the name field of a plot line (after adding one). */
  focusPlotLine(id: string) {
    const input = this.legend.querySelector<HTMLInputElement>(`input[data-plot="${CSS.escape(id)}"]`);
    if (!input) return;
    input.focus();
    input.select();
  }

  /** Shows a story line's name in the legend (from another window, #193) – `id` = its key as in the legend. */
  revealLine(id: string) {
    const input = this.legend.querySelector<HTMLInputElement>(`input[data-plot="${CSS.escape(id)}"]`);
    if (input) showFound(input);
  }

  /** Brings a scene's card into view and highlights it (from another window, #193). */
  revealScene(id: string) {
    const s = this.scenes.find((x) => x.id === id);
    const card = s && this.grid.querySelector<HTMLElement>(`.card[data-index="${s.index}"]`);
    if (!card) return;
    showFound(card);
  }

  /**
   * The scenes may have changed elsewhere (Zpět / Znovu, the scene panel, #193): re-rendered only when
   * something the board shows is different – never for what is being typed on the board itself.
   * A synopsis or a line name being edited keeps the focus and the caret across the re-render.
   */
  update(scenes: SceneInfo[], plot: PlotLine[]) {
    if (boardSig(scenes, plot) === this.shownSig && (!this.stale || isSorting(this.grid))) {
      this.scenes = scenes;
      this.plot = plot;
      this.waiting = null; // a change that came during a drag was taken back
      // Another paper size: another width of the cards, with it maybe another number of them in a row.
      const cols = this.cols;
      if (!isSorting(this.grid) && !composingIn(this.host) && this.updateLayout() !== cols) this.render(scenes, plot);
      return;
    }
    const a = document.activeElement;
    const field = (a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement) && this.host.contains(a) ? a : null;
    const card = field?.closest<HTMLElement>('.card');
    const sceneId = card ? this.scenes[Number(card.dataset.index)]?.id : undefined;
    const plotId = field?.dataset.plot;
    const sel = field ? [field.selectionStart ?? 0, field.selectionEnd ?? 0] : null;
    const dir = field?.selectionDirection ?? undefined;
    const was = field?.value ?? '';
    this.render(scenes, plot);
    if (!field || !sel || this.waiting) return;
    const again = sceneId
      ? this.grid.querySelector<HTMLTextAreaElement>(`.card[data-index="${scenes.find((s) => s.id === sceneId)?.index ?? -1}"] textarea.synopsis`)
      : plotId
        ? this.legend.querySelector<HTMLInputElement>(`input[data-plot="${CSS.escape(plotId)}"]`)
        : null;
    if (!again) return;
    again.focus({ preventScroll: true });
    // A colleague's change of the same text: the caret between the same words (#679).
    const from = movedCaret(was, again.value, sel[0], sel[0] !== sel[1]);
    again.setSelectionRange(from, Math.max(from, movedCaret(was, again.value, sel[1])), dir);
  }

  render(scenes: SceneInfo[], plot: PlotLine[]) {
    if (isSorting(this.grid) || composingIn(this.host)) {
      this.waiting = { scenes, plot }; // drawn after it
      return;
    }
    this.waiting = null;
    const keep = this.focusKey();
    this.renderAll(scenes, plot);
    this.restoreFocus(keep);
  }

  /** A line's name as typed in the legend, in all that says it too – the board isn't drawn again for it. */
  private nameLine(id: string, name: string) {
    const line = `[data-plot="${CSS.escape(id)}"]`;
    const say = (el: Element, label: string) => el.setAttribute('aria-label', label);
    for (const c of this.grid.querySelectorAll<HTMLElement>(`.chip${line}`)) {
      say(c, name);
      c.title = name;
    }
    for (const b of this.legend.querySelectorAll(`.swatch${line}`)) say(b, `Barva linky ${name || 'bez názvu'}`);
    for (const b of this.legend.querySelectorAll(`.legend-del${line}`)) say(b, `Smazat linku ${name || 'bez názvu'}`);
  }

  /** What the project has now: also what waits to be drawn. */
  private newest(): { scenes: SceneInfo[]; plot: PlotLine[] } {
    return this.waiting ?? { scenes: this.scenes, plot: this.plot };
  }

  /** A synopsis typed on a card. */
  private synopsisTyped(id: string, text: string) {
    for (const list of [this.scenes, this.waiting?.scenes ?? []]) for (const s of list) if (s.id === id) s.synopsis = text;
    this.shownSig = boardSig(this.scenes, this.plot); // what is typed is shown already
    this.ev.synopsis(id, text);
  }

  /**
   * What has the focus on the board, by what survives a redraw (#195): the scene (its id, not its
   * place – ◀ ▶ move it), the control and the plot line. A key user stays on the chip / arrow / bin.
   */
  private focusKey(): BoardFocus | null {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body || !this.host.contains(a)) return null;
    // The card itself (shown from elsewhere: navigate.ts showFound).
    if (a.classList.contains('card')) return { scene: this.scenes[Number(a.dataset.index)]?.id, sel: '' };
    const plot = a.dataset.plot ? `[data-plot="${CSS.escape(a.dataset.plot)}"]` : '';
    const cls = [...a.classList].find((c) => ['chip', 'left', 'right', 'card-title', 'synopsis', 'drag-handle', 'swatch', 'legend-del', 'legend-add', 'card-add'].includes(c));
    if (!cls && !(a instanceof HTMLInputElement)) return null;
    const sel = cls ? `.${cls}${plot}` : `input${plot}`;
    const card = a.closest<HTMLElement>('.card');
    const scene = card ? this.scenes[Number(card.dataset.index)]?.id : undefined;
    const before = a.dataset.before;
    const caret: BoardFocus['caret'] = a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement ? [a.selectionStart ?? 0, a.selectionEnd ?? 0, a.selectionDirection ?? undefined] : undefined;
    return { scene, sel: before !== undefined ? `${sel}[data-before="${before}"]` : sel, caret };
  }

  private restoreFocus(k: BoardFocus | null) {
    // Still on the board: what has it stayed in the page.
    if (!k || (document.activeElement !== document.body && this.host.contains(document.activeElement))) return;
    let scope: ParentNode = this.host;
    if (k.scene) {
      const i = this.scenes.find((s) => s.id === k.scene)?.index;
      const card = i === undefined ? null : this.grid.querySelector<HTMLElement>(`.card[data-index="${i}"]`);
      if (!card) return;
      if (!k.sel) {
        card.tabIndex = -1;
        card.focus({ preventScroll: true });
        return;
      }
      scope = card;
    }
    if (!k.sel) return;
    const el = scope.querySelector<HTMLElement>(k.sel);
    if (!el || el === document.activeElement) return;
    el.focus({ preventScroll: true });
    if (k.caret && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) el.setSelectionRange(...k.caret);
  }

  private renderAll(scenes: SceneInfo[], plot: PlotLine[]) {
    this.shownSig = boardSig(scenes, plot);
    this.stale = false;
    this.scenes = scenes;
    this.plot = plot;
    const cols = this.updateLayout();

    this.legend.replaceChildren(
      ...plot.map((p) => {
        const wrap = document.createElement('div');
        wrap.className = 'legend-item';
        const sw = btn('swatch', '', `Barva linky ${p.name || 'bez názvu'}`);
        sw.dataset.plot = p.id;
        sw.style.background = p.color;
        sw.setAttribute('aria-haspopup', 'dialog');
        sw.title = 'Změnit barvu dějové linky';
        const input = document.createElement('input');
        input.value = p.name;
        input.dataset.plot = p.id;
        input.setAttribute('aria-label', 'Název dějové linky');
        input.addEventListener('input', () => {
          this.ev.renamePlotLine(p.id, input.value);
          if (!this.ev.readOnly?.()) for (const list of [this.plot, this.waiting?.plot ?? []]) for (const x of list) if (x.id === p.id) x.name = input.value;
          if (!this.ev.readOnly?.()) this.nameLine(p.id, input.value);
          else this.stale = true;
          this.shownSig = boardSig(this.scenes, this.plot); // the line's name, as typed, is shown already
        });
        followProject(fieldPlace(input, 'f', 'plotLines', `plotLines[${p.id}].name`), () => this.newest().plot.find((x) => x.id === p.id)?.name);
        const del = btn('legend-del', '', `Smazat linku ${p.name || 'bez názvu'}`);
        del.dataset.plot = p.id;
        // The last line stays (a project always has one, as on the Beat Board).
        del.disabled = plot.length <= 1;
        del.title = del.disabled ? 'Poslední linku smazat nejde' : 'Smazat dějovou linku';
        del.setAttribute('aria-haspopup', 'menu');
        const trash = icon('trash');
        // Explicit size: the icon is not inside a .btn, so no global rule sizes it for us.
        trash.setAttribute('width', '16');
        trash.setAttribute('height', '16');
        del.append(trash);
        wrap.append(sw, input, del);
        return wrap;
      }),
      plusButton(),
    );

    if (!scenes.length) {
      const empty = document.createElement('p');
      empty.className = 'board-empty';
      empty.textContent = 'Nástěnka je prázdná. Kartičky vznikají automaticky ze záhlaví scén v editoru.';
      this.grid.replaceChildren(empty);
      return;
    }

    const items: HTMLElement[] = [];
    scenes.forEach((s, i) => {
      // The "+" slot sits in the gap before the card; the last card gets one after it as well.
      const lead = insertSlot(s.index, `Vložit novou scénu před scénu ${s.label}`);
      // The first slot of a row carries the offset that keeps every row on the same card column.
      if (i % cols === 0) lead.classList.add('card-ins-row');
      items.push(lead);
      const card = document.createElement('article');
      card.className = 'card' + (s.omitted ? ' omitted' : '');
      card.dataset.index = String(s.index);
      card.dataset.scene = s.id;
      if (s.id === this.current) markCard(card, true);
      const color = plot.find((p) => p.id === s.color)?.color;
      if (color) card.style.setProperty('--c', color);

      const head = document.createElement('div');
      head.className = 'card-head';
      const handle = btn('drag-handle', '⠿', 'Přetáhnout kartičku');
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = s.label;
      const title = btn('card-title', s.heading, 'Otevřít scénu v editoru');
      // An omitted scene (#355, D-173): its content is in the stash.
      if (s.omitted) {
        const tag = document.createElement('span');
        tag.className = 'omit-tag';
        tag.textContent = 'vypuštěno · v odkladišti';
        title.append(tag);
      }
      head.append(handle, num, title);

      const syn = document.createElement('textarea');
      syn.className = 'synopsis';
      syn.rows = 4;
      syn.placeholder = s.preview || 'Synopse scény (netiskne se)…';
      syn.value = s.synopsis;
      syn.setAttribute('aria-label', `Synopse scény ${s.label}`);
      syn.addEventListener('input', () => this.synopsisTyped(s.id, syn.value));
      followProject(fieldPlace(syn, 'blocks', s.id, 'synopsis'), () => this.newest().scenes.find((x) => x.id === s.id)?.synopsis);

      const chars = document.createElement('div');
      chars.className = 'card-chars';
      chars.textContent = s.characters.join(' · ');

      const foot = document.createElement('div');
      foot.className = 'card-foot';
      const chips = document.createElement('div');
      chips.className = 'chips';
      for (const p of plot) {
        const c = btn('chip', '', p.name);
        c.dataset.plot = p.id;
        c.style.setProperty('--chip', p.color);
        c.setAttribute('aria-pressed', String(s.color === p.id));
        c.title = p.name;
        chips.append(c);
      }
      const nav = document.createElement('div');
      nav.className = 'reorder-h';
      nav.append(btn('left', '◀', 'Posunout dříve'), btn('right', '▶', 'Posunout později'));
      foot.append(chips, nav);

      card.append(head, chars, syn, foot);
      if (i === scenes.length - 1) {
        // The append slot sits on the right edge of the last card – as a separate flex item it
        // would wrap alone into an empty row whenever the last row is exactly full.
        card.append(insertSlot(s.index + 1, 'Vložit novou scénu na konec', true));
      }
      items.push(card);
      // At a row break there is a "+" at the end of the upper row and another at the start of
      // the lower row (the next iteration adds the leading slot), exactly like
      // slot, card, slot | slot, card.
      if ((i + 1) % cols === 0 && i < scenes.length - 1) {
        const next = scenes[i + 1];
        items.push(insertSlot(next.index, `Vložit novou scénu před scénu ${next.label}`));
        // A full-width zero-height line break: the wider column would otherwise let the next
        // row's leading slot join this row, and the "+" would end up at the wrong edge.
        const br = document.createElement('div');
        br.className = 'card-break';
        br.setAttribute('aria-hidden', 'true');
        items.push(br);
      }
    });
    // A card that says the same stays (D-257): a scene moved is two new cards, not the hundreds of a long script (#773).
    arrange(this.grid, items, ':not(*)');
  }

  /**
   * The scene of the script's caret (#193, like the Beat Board's playhead #162): its card is marked,
   * and brought into view when it is another scene than last time (a place found by hand stays).
   */
  follow(sceneId: string | undefined) {
    const changed = (sceneId ?? null) !== this.current;
    this.current = sceneId ?? null;
    const card = this.markCurrent();
    if (changed && card) card.scrollIntoView({ block: 'nearest' });
  }

  private markCurrent(): HTMLElement | null {
    let found: HTMLElement | null = null;
    for (const card of Array.from(this.grid.querySelectorAll<HTMLElement>('.card'))) {
      const on = !!this.current && this.scenes[Number(card.dataset.index)]?.id === this.current;
      markCard(card, on);
      if (on) found = card;
    }
    return found;
  }
}

function btn(cls: string, text: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.setAttribute('aria-label', label);
  return b;
}

/** The card of the scene of the script's caret. */
function markCard(card: HTMLElement, on: boolean) {
  card.classList.toggle('card-current', on);
  if (on) card.setAttribute('aria-current', 'true');
  else card.removeAttribute('aria-current');
}

/** Insert slot between cards; `end` places it on the right edge of the last card. */
function insertSlot(before: number, label: string, end = false): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.className = 'card-ins' + (end ? ' card-ins-end' : '');
  const add = btn('card-add', '+', label);
  add.dataset.before = String(before);
  wrap.append(add);
  return wrap;
}

function plusButton(): HTMLButtonElement {
  const b = btn('legend-add', '', 'Přidat dějovou linku');
  b.title = 'Přidat dějovou linku';
  const plus = document.createElement('span');
  plus.className = 'legend-add-plus';
  plus.textContent = '+';
  b.append(plus);
  return b;
}

/** Everything a card or the legend shows: equal = nothing to re-render (#193). */
export function boardSig(scenes: readonly SceneInfo[], plot: readonly PlotLine[]): string {
  return JSON.stringify([
    scenes.map((s) => [s.id, s.index, s.label, s.heading, s.synopsis, s.preview, s.color ?? '', s.characters, !!s.omitted]),
    plot.map((p) => [p.id, p.name, p.color]),
  ]);
}
