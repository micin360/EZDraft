import { SceneInfo } from './scenes';
import { PlotLine } from './types';
import { enableSortable, isSorting } from './sortable';
import { MenuItem, showContextMenu } from './contextmenu';
import { revealMenu } from './navigate';
import { isWorkspaceId } from './workspaces';
import { showText } from './domwrite';

export interface SidebarEvents {
  select(id: string): void;
  /** Moves scene `id` next to scene `targetId`: behind it (`after`) or in front (ids, never places – #575). */
  move(id: string, targetId: string, after: boolean): void;
  remove(id: string): void;
  /** The project can only be read now: the menu's changes are offered as unavailable. */
  readOnly?(): boolean;
  /** Inserts a new scene in front of scene `beforeId` (null = at the end). */
  insert(beforeId: string | null): void;
  /**
   * Beat Board cards linked to a scene, in story order (D-112); `line` = the card's line when it differs
   * from the scene's (D-132: shown, never forced).
   */
  beatsOf?(sceneId: string): { id: string; title: string; line?: string }[];
  /** Putting right a card whose line differs from the scene's (D-132): menu items, the history ↶ reaches. */
  lineFix?(sceneId: string): MenuItem[];
  /** „Vypustit scénu“ / „Obnovit scénu“ (#355, D-173). */
  stashMenu?(sceneId: string): MenuItem[];
  /** Opens a card on the Beat Board. */
  openBeat?(beatId: string): void;
  /** Sets the scene's plot line (undefined = none) – the same as its chips on the Nástěnka (#195). */
  plotLine?(sceneId: string, lineId: string | undefined): void;
  /** Assignments and statuses of scenes (#348, D-174): the menu items „Přiřadit“ / „Stav“. */
  workMenus?(sceneId: string): MenuItem[];
  /** The scene's assignment and status as chips (null = none) and in words (for screen readers). */
  workChips?(sceneId: string): HTMLElement | null;
  workWords?(sceneId: string): string;
  /** The options of the filter „Přiřazení a stav“ (none = the filter is hidden) and whether a scene passes one. */
  workFilters?(): { value: string; label: string }[];
  workPasses?(sceneId: string, filter: string): boolean;
  /** Whether the panel is on screen (absent = always): hidden, it is not drawn until `shown()` (#708). */
  onScreen?(): boolean;
}

export class Sidebar {
  private list: HTMLUListElement;
  private q: HTMLInputElement;
  private charSel: HTMLSelectElement;
  private locSel: HTMLSelectElement;
  private workSel: HTMLSelectElement;
  private count: HTMLElement;
  private scenes: SceneInfo[] = [];
  private plot: PlotLine[] = [];
  private visible: SceneInfo[] = [];
  private activeIndex = -1;
  /** What came during a drag (#575): drawn when it ends – the scenes being dragged keep their places until then. */
  private waiting: [SceneInfo[], PlotLine[], number] | null = null;
  /** Something came while the panel was hidden (#708): drawn when it is shown. */
  private stale = false;
  /** The rows drawn, by what they show (#708): a row that shows the same stays the same element. */
  private rows = new Map<string, HTMLElement>();

  constructor(host: HTMLElement, private ev: SidebarEvents) {
    host.innerHTML = `
      <div class="sb-top">
        <div class="sb-head"><strong>Scény</strong><span class="sb-count"></span></div>
        <div class="sb-filters">
          <input type="search" class="sb-q" placeholder="Hledat ve scénách…" aria-label="Hledat ve scénách" />
          <div class="sb-row">
            <select class="sb-char" aria-label="Filtrovat podle postavy"><option value="">Všechny postavy</option></select>
            <select class="sb-loc" aria-label="Filtrovat podle lokace"><option value="">Všechny lokace</option></select>
          </div>
          <select class="sb-work" aria-label="Filtrovat podle přiřazení a stavu" hidden><option value="">Všechny scény</option></select>
        </div>
      </div>
      <ul class="scene-list" aria-label="Seznam scén"></ul>`;
    this.list = host.querySelector('.scene-list')!;
    this.q = host.querySelector('.sb-q')!;
    this.charSel = host.querySelector('.sb-char')!;
    this.locSel = host.querySelector('.sb-loc')!;
    this.workSel = host.querySelector('.sb-work')!;
    this.workSel.addEventListener('change', () => this.renderList());
    this.count = host.querySelector('.sb-count')!;

    this.q.addEventListener('input', () => this.renderList());
    this.charSel.addEventListener('change', () => this.renderList());
    this.locSel.addEventListener('change', () => this.renderList());

    this.list.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const add = t.closest<HTMLElement>('.scene-add');
      if (add) {
        this.ev.insert(this.scenes[Number(add.dataset.before)]?.id ?? null);
        return;
      }
      const beat = t.closest<HTMLElement>('.scene-beat');
      if (beat) {
        this.ev.openBeat?.(beat.dataset.beat ?? '');
        return;
      }
      const li = t.closest<HTMLElement>('.scene-item');
      if (!li) return;
      const idx = Number(li.dataset.index);
      const pos = this.visible.findIndex((s) => s.index === idx);
      const scene = this.scenes[idx];
      if (t.closest('.up')) {
        if (pos > 0) this.ev.move(scene.id, this.visible[pos - 1].id, false);
        if (scene) this.ev.select(scene.id);
      } else if (t.closest('.down')) {
        if (pos >= 0 && pos < this.visible.length - 1) this.ev.move(scene.id, this.visible[pos + 1].id, true);
        if (scene) this.ev.select(scene.id);
      } else if (!t.closest('.reorder')) {
        // Anywhere on the card (top bar included) opens the scene, not just the text button.
        if (scene) this.ev.select(scene.id);
      }
    });

    enableSortable(this.list, {
      item: '.scene-item',
      handle: '.drag-handle',
      ignore: '.reorder button',
      layout: 'row',
      scroller: this.list,
      onStart: (pos, touch) => {
        const s = this.visible[pos];
        if (s && !touch) this.ev.select(s.id);
      },
      onDrop: (fp, tp) => {
        const s = this.visible[fp];
        const to = this.visible[tp];
        if (s && to && s !== to) {
          this.ev.move(s.id, to.id, tp > fp);
          this.ev.select(s.id);
        }
      },
      onEnd: () => {
        const w = this.waiting;
        this.waiting = null;
        if (w) this.update(...w);
      },
      onPress: (pos, x, y) => {
        const s = this.visible[pos];
        if (s) this.openMenu(s, x, y);
      },
    });

    this.list.addEventListener('contextmenu', (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>('.scene-item');
      if (!li || isSorting(this.list) || (e as PointerEvent).pointerType === 'touch') return;
      e.preventDefault();
      const s = this.scenes[Number(li.dataset.index)];
      if (s) this.openMenu(s, e.clientX, e.clientY);
    });
  }

  private openMenu(s: SceneInfo, x: number, y: number) {
    const ro = this.ev.readOnly?.() ?? false;
    const items: MenuItem[] = [{ label: 'Přejít na scénu', action: () => this.ev.select(s.id) }, ...revealMenu({ kind: 'scene', id: s.id }, ['editor', currentView()])];
    // The scene's plot line where the Nástěnka isn't shown (Editor, Beat Board; #195). A line that is
    // gone counts as none.
    const set = this.ev.plotLine;
    if (set && this.plot.length) {
      const cur = this.plot.some((p) => p.id === s.color) ? s.color : undefined;
      items.push({
        label: 'Dějová linka',
        disabled: ro,
        submenu: [
          ...this.plot.map((p): MenuItem => ({ label: `${p.id === cur ? '✓ ' : ''}${p.name || 'Dějová linka'}`, action: () => p.id !== cur && set(s.id, p.id) })),
          { separator: true, label: '' },
          { label: `${cur ? '' : '✓ '}Bez linky`, action: () => cur && set(s.id, undefined) },
        ],
      });
    }
    items.push(...(this.ev.lineFix?.(s.id) ?? []).map((i) => (ro && !i.separator ? { ...i, disabled: true } : i)));
    items.push(...(this.ev.workMenus?.(s.id) ?? []));
    items.push(...(this.ev.stashMenu?.(s.id) ?? []));
    items.push({ separator: true, label: '' }, { label: 'Smazat scénu', danger: true, disabled: ro, action: () => this.ev.remove(s.id) });
    showContextMenu(x, y, items);
  }

  update(scenes: SceneInfo[], plot: PlotLine[], activeIndex: number) {
    if (isSorting(this.list)) {
      this.waiting = [scenes, plot, activeIndex]; // drawn after the drag
      return;
    }
    this.waiting = null;
    this.scenes = scenes;
    this.plot = plot;
    this.activeIndex = activeIndex;
    this.draw();
  }

  private draw() {
    this.stale = this.ev.onScreen?.() === false;
    // A filter set goes when its value does, in a hidden panel too – never back with a later project.
    if (this.stale && !this.charSel.value && !this.locSel.value && !this.workSel.value) return;
    const scenes = this.scenes;
    this.fillSelect(this.charSel, 'Všechny postavy', scenes.flatMap((s) => s.characters));
    this.fillSelect(this.locSel, 'Všechny lokace', scenes.map((s) => s.location));
    this.fillWork();
    if (!this.stale) this.renderList();
  }

  /** Re-renders the list (the card links under each scene changed; assignments, statuses). */
  refresh() {
    if (isSorting(this.list)) return;
    if (this.ev.onScreen?.() === false) {
      this.stale = true;
      return;
    }
    if (this.stale) return this.draw();
    this.fillWork();
    this.renderList();
  }

  /** The panel may be on screen again (another workspace, its button): what came meanwhile is drawn. */
  shown() {
    if (this.stale && !isSorting(this.list)) this.draw();
  }

  /** The filter „Přiřazení a stav“ (#348, D-174): shown only when there is something to filter by. */
  private fillWork() {
    const opts = this.ev.workFilters?.() ?? [];
    const sel = this.workSel;
    const key = JSON.stringify(opts);
    if (sel.dataset.key !== key) {
      sel.dataset.key = key;
      const current = sel.value;
      sel.replaceChildren(new Option('Všechny scény', ''), ...opts.map((o) => new Option(o.label, o.value)));
      sel.value = opts.some((o) => o.value === current) ? current : '';
    }
    if (sel.hidden !== !opts.length) sel.hidden = !opts.length;
  }

  setActive(index: number) {
    if (index === this.activeIndex) return;
    this.activeIndex = index;
    if (this.stale) return; // drawn with it once the panel is shown
    for (const li of Array.from(this.list.children) as HTMLElement[]) {
      const on = Number(li.dataset.index) === index;
      li.classList.toggle('active', on);
      if (on) li.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  private fillSelect(sel: HTMLSelectElement, allLabel: string, values: string[]) {
    const uniq = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'cs'));
    const key = uniq.join('\u0000');
    if (sel.dataset.key === key) return;
    sel.dataset.key = key;
    const current = sel.value;
    sel.replaceChildren(new Option(allLabel, ''), ...uniq.map((v) => new Option(v, v)));
    sel.value = uniq.includes(current) ? current : '';
  }

  private renderList() {
    const q = this.q.value.trim().toLocaleUpperCase('cs');
    const ch = this.charSel.value;
    const loc = this.locSel.value;
    this.visible = this.scenes.filter(
      (s) =>
        (!ch || s.characters.includes(ch)) &&
        (!loc || s.location === loc) &&
        (!this.workSel.value || !this.ev.workPasses || this.ev.workPasses(s.id, this.workSel.value)) &&
        (!q ||
          s.heading.includes(q) ||
          s.characters.some((c) => c.includes(q)) ||
          s.synopsis.toLocaleUpperCase('cs').includes(q)),
    );
    const filtered = this.visible.length !== this.scenes.length;
    showText(this.count, filtered ? `${this.visible.length} / ${this.scenes.length}` : String(this.scenes.length));

    if (!this.scenes.length) {
      const li = document.createElement('li');
      li.className = 'sb-empty';
      li.textContent = 'Zatím žádné scény. Začněte řádek „INT.“ nebo „EXT.“, případně Ctrl+1.';
      this.rows = new Map();
      this.list.replaceChildren(li);
      return;
    }

    const rows = new Map<string, HTMLElement>();
    /** The row drawn before when it shows the same (`key`), else a new one. */
    const row = (key: string, make: () => HTMLElement): HTMLElement => {
      const li = this.rows.get(key) ?? make();
      rows.set(key, li);
      return li;
    };

    const items: HTMLElement[] = [];
    const slot = (before: number, label: string) =>
      void items.push(
        row(`+${before} ${label}`, () => {
          const li = document.createElement('li');
          li.className = 'scene-ins';
          const add = button('scene-add', '+', label);
          add.dataset.before = String(before);
          li.append(add);
          return li;
        }),
      );

    this.visible.forEach((s, i) => {
      // The + is a list item of its own: before the first scene, between each pair, after the last.
      if (i === 0) slot(s.index, 'Vložit novou scénu na začátek');
      const color = this.plot.find((p) => p.id === s.color)?.color;
      const chips = this.ev.workChips?.(s.id);
      const words = this.ev.workWords?.(s.id);
      const beats = this.ev.beatsOf?.(s.id) ?? [];
      const key = JSON.stringify([s.id, s.index, s.label, s.heading, s.characters, s.synopsis, !!s.omitted, color, chips?.outerHTML, words, beats.map((x) => [x.id, x.title, x.line])]);
      const li = row(key, () => this.sceneRow(s, color, chips, words, beats));
      const on = s.index === this.activeIndex;
      if (li.classList.contains('active') !== on) li.classList.toggle('active', on);
      items.push(li);
      slot(s.index + 1, `Vložit novou scénu za scénu ${s.label}`);
    });
    this.rows = rows;
    this.place(items);
  }

  /** The list shows exactly `items`; the ones already in their places are not touched (#708). */
  private place(items: HTMLElement[]) {
    const have = [...this.list.children];
    if (have.length !== items.length) return this.list.replaceChildren(...items);
    const other = items.flatMap((li, i) => (li === have[i] ? [] : [i]));
    // A row that only moved (a drag) can't be put in one by one: all of them.
    if (other.some((i) => items[i].parentNode === this.list)) return this.list.replaceChildren(...items);
    for (const i of other) have[i].replaceWith(items[i]);
  }

  private sceneRow(s: SceneInfo, color: string | undefined, chips: HTMLElement | null | undefined, words: string | undefined, beats: { id: string; title: string; line?: string }[]): HTMLElement {
    const li = document.createElement('li');
    li.className = 'scene-item' + (s.omitted ? ' omitted' : '');
    li.dataset.index = String(s.index);
    if (color) li.style.setProperty('--c', color);

    const top = document.createElement('div');
    top.className = 'scene-clip-top';
    const handle = button('drag-handle', '⠿', 'Přetáhnout scénu');
    const num = span('num', s.label);
    const reorder = document.createElement('div');
    reorder.className = 'reorder';
    reorder.append(button('up', '◀', 'Posunout doleva'), button('down', '▶', 'Posunout doprava'));
    top.append(handle, num, reorder);

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'scene-main';
    const heading = span('heading', s.heading);
    main.append(heading);
    // An omitted scene (#355, D-173): its content is in the stash.
    if (s.omitted) heading.append(span('omit-tag', 'vypuštěno · v odkladišti'));
    if (s.characters.length) main.append(span('chars', s.characters.join(', ')));
    if (s.synopsis) main.append(span('scene-synopsis', s.synopsis));
    // Its parts are lines, with nothing between them in the text: run together they were read as one word (#598).
    main.setAttribute('aria-label', [s.heading, s.omitted ? 'vypuštěno, v odkladišti' : '', s.characters.join(', '), s.synopsis].map((x) => (x ?? '').trim()).filter(Boolean).join(', '));
    if (chips) top.insertBefore(chips, reorder);
    if (words) main.setAttribute('aria-description', words);

    li.append(top, main);
    if (beats.length) {
      const row = document.createElement('div');
      row.className = 'scene-beats';
      for (const x of beats) {
        const title = x.title.trim() || 'Kartička bez názvu';
        const off = x.line ? `, kartička je v jiné lince („${x.line}“) než scéna` : '';
        const btn = button('scene-beat', title, `Otevřít kartičku „${title}“ na Beat Boardu${off}`);
        btn.dataset.beat = x.id;
        btn.title = x.line ? `${title}\nKartička je v lince „${x.line}“, scéna v jiné (srovnat: pravé tlačítko na scéně)` : title;
        if (x.line) {
          btn.classList.add('off-line');
          const mark = span('scene-beat-off', '≠');
          mark.setAttribute('aria-hidden', 'true');
          btn.prepend(mark);
        }
        row.append(btn);
      }
      li.append(row);
    }
    return li;
  }
}

function span(cls: string, text: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function button(cls: string, text: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.setAttribute('aria-label', label);
  return b;
}

/** The workspace the panel is shown in (main.ts keeps it on <body>); null when unknown. */
function currentView() {
  const v = document.body.dataset.view;
  return isWorkspaceId(v) ? v : null;
}
