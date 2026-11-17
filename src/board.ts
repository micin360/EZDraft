import { SceneInfo } from './scenes';
import { PlotLine } from './types';
import { enableSortable, isSorting } from './sortable';
import { showContextMenu } from './contextmenu';

export interface BoardEvents {
  open(id: string): void;
  move(from: number, to: number): void;
  synopsis(id: string, text: string): void;
  color(id: string, color: string | undefined): void;
  renamePlotLine(id: string, name: string): void;
  remove(index: number): void;
}

/** Beat board – one index card per scene with synopsis and plot-line colour tags. */
export class Board {
  private legend: HTMLElement;
  private grid: HTMLElement;
  private scenes: SceneInfo[] = [];

  constructor(host: HTMLElement, private ev: BoardEvents) {
    host.innerHTML = `
      <div class="board-legend" aria-label="Dějové linky"></div>
      <div class="board-grid"></div>`;
    this.legend = host.querySelector('.board-legend')!;
    this.grid = host.querySelector('.board-grid')!;

    this.grid.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const card = t.closest<HTMLElement>('.card');
      if (!card) return;
      const idx = Number(card.dataset.index);
      const scene = this.scenes[idx];
      if (!scene) return;
      const chip = t.closest<HTMLElement>('.chip');
      if (chip) {
        const c = chip.dataset.plot;
        this.ev.color(scene.id, scene.color === c ? undefined : c);
      } else if (t.closest('.card-title')) {
        this.ev.open(scene.id);
      } else if (t.closest('.left')) {
        if (idx > 0) this.ev.move(idx, idx - 1);
      } else if (t.closest('.right')) {
        if (idx < this.scenes.length - 1) this.ev.move(idx, idx + 1);
      }
    });

    this.grid.addEventListener('input', (e) => {
      const t = e.target as HTMLElement;
      if (!(t instanceof HTMLTextAreaElement)) return;
      const card = t.closest<HTMLElement>('.card');
      const scene = card ? this.scenes[Number(card.dataset.index)] : undefined;
      if (scene) {
        scene.synopsis = t.value;
        this.ev.synopsis(scene.id, t.value);
      }
    });

    this.legend.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.dataset.plot) this.ev.renamePlotLine(t.dataset.plot, t.value);
    });

    enableSortable(this.grid, {
      item: '.card',
      handle: '.drag-handle',
      ignore: 'textarea, input, .chip, .reorder-h button',
      layout: 'grid',
      scroller: host,
      onDrop: (from, to) => this.ev.move(from, to),
      onPress: (pos, x, y) => this.openMenu(pos, x, y),
    });

    this.grid.addEventListener('contextmenu', (e) => {
      const t = e.target as HTMLElement;
      const card = t.closest<HTMLElement>('.card');
      // Keep the native menu (copy/paste) inside the synopsis.
      if (!card || t.closest('textarea, input') || isSorting(this.grid) || (e as PointerEvent).pointerType === 'touch') return;
      e.preventDefault();
      this.openMenu(Number(card.dataset.index), e.clientX, e.clientY);
    });
  }

  private openMenu(index: number, x: number, y: number) {
    const s = this.scenes[index];
    if (!s) return;
    showContextMenu(x, y, [
      { label: 'Otevřít v editoru', action: () => this.ev.open(s.id) },
      { label: 'Smazat scénu', danger: true, action: () => this.ev.remove(s.index) },
    ]);
  }

  render(scenes: SceneInfo[], plot: PlotLine[]) {
    if (isSorting(this.grid)) return; // re-rendered after the drop
    this.scenes = scenes;

    this.legend.replaceChildren(
      ...plot.map((p) => {
        const wrap = document.createElement('label');
        wrap.className = 'legend-item';
        const sw = document.createElement('span');
        sw.className = 'swatch';
        sw.style.background = p.color;
        const input = document.createElement('input');
        input.value = p.name;
        input.dataset.plot = p.id;
        input.setAttribute('aria-label', 'Název dějové linky');
        wrap.append(sw, input);
        return wrap;
      }),
    );

    if (!scenes.length) {
      const empty = document.createElement('p');
      empty.className = 'board-empty';
      empty.textContent = 'Nástěnka je prázdná. Kartičky vznikají automaticky ze záhlaví scén v editoru.';
      this.grid.replaceChildren(empty);
      return;
    }

    this.grid.replaceChildren(
      ...scenes.map((s) => {
        const card = document.createElement('article');
        card.className = 'card';
        card.dataset.index = String(s.index);
        const color = plot.find((p) => p.id === s.color)?.color;
        if (color) card.style.setProperty('--c', color);

        const head = document.createElement('div');
        head.className = 'card-head';
        const handle = btn('drag-handle', '⠿', 'Přetáhnout kartičku');
        const num = document.createElement('span');
        num.className = 'num';
        num.textContent = s.label;
        const title = btn('card-title', s.heading, 'Otevřít scénu v editoru');
        head.append(handle, num, title);

        const syn = document.createElement('textarea');
        syn.className = 'synopsis';
        syn.rows = 4;
        syn.placeholder = s.preview || 'Synopse scény (netiskne se)…';
        syn.value = s.synopsis;
        syn.setAttribute('aria-label', `Synopse scény ${s.label}`);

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

        card.append(head, syn, chars, foot);
        return card;
      }),
    );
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
