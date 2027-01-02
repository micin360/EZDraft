/**
 * Scene Breakdown – side panel for the scene with the caret (#349, D-171): the scene's items by category
 * (assigned by hand, tagged in its text, characters from its cues and the location from its heading),
 * the breakdown mode with the category keys, suggested marks (confirmed only), possible duplicates and
 * their merging, the breakdown sheet (PDF, CSV), and quick add (existing item, or a new one in the Bible).
 *
 * Every change is one step of the script's Zpět / Znovu (the host's `step`).
 */
import type { Project } from './types';
import { scenePlotLine, type SceneInfo } from './scenes';
import { detectInScene, findByName, isLinked, link, linkAllDetected, newEntity, titleCase } from './bible';
import { avatar } from './bibleview';
import { holdsHere } from './askdelete';
import { stripInvisible } from './shorttext';
import { draftChanged } from './draftsignal';
import { reveal } from './navigate';
import { giveBack, noteFocus, typingTarget, writtenIn } from './focusreturn';
import { showContextMenu, type MenuItem } from './contextmenu';
import { afterClick, focusView } from './leftbehind';
import { holdScroll, redrawKeeping } from './redraw';
import {
  acceptSuggestions,
  addCustomCat,
  allCats,
  catInfo,
  duplicateGroups,
  mergeEntities,
  removeCustomCat,
  removeFromScene,
  sceneItems,
  setCategory,
  suggestMarks,
  suggestionChecked,
  type SceneItem,
  type Suggestion,
} from './breakdowntags';

/** A season's item could not be merged (#361): its texts are edited in the season. */
const SEASON_MERGE_MSG = 'Položku ze série nejde sloučit s položkou, která má vlastní jména, popis nebo obrázky – ty se u položky ze série upravují v souboru série. Přeneste je tam a pak slučte.';

export interface BreakdownHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** Index of the scene with the caret (-1 = none). */
  currentScene(): number;
  /** Runs a change of the breakdown as one step of the script's Zpět / Znovu; false = nothing changed. */
  step(f: (p: Project) => boolean): boolean;
  openInBible(entityId: string): void;
  showPanel(open: boolean): void;
  readOnly(): boolean;
  say(text: string): void;
  /** The breakdown mode in the script (breakdownmarks.ts). */
  modeActive(): boolean;
  toggleMode(): void;
  /** Tags the script's selection with a category (the mode's key). */
  tag(catId: string): void;
  /** The breakdown sheet of a scene or of the whole script (`sceneId` null). */
  exportSheet(kind: 'pdf' | 'csv', sceneId: string | null): void;
  prompt(title: string, label: string, value: string, ok: string): Promise<string | null>;
  /** The scene's shots in the Záběry workspace (#271). */
  openShots?(sceneId: string): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  return b;
}

/** An <option> (the test DOM has no `Option` constructor). */
function opt(label: string, value = label): HTMLOptionElement {
  const o = h('option', '', label);
  o.value = value;
  return o;
}

const dot = (color: string) => {
  const d = h('span', 'bd-dot');
  d.style.setProperty('--c', color);
  d.setAttribute('aria-hidden', 'true');
  return d;
};

const marksWord = (n: number) => (n === 1 ? '1 značka' : n >= 2 && n <= 4 ? `${n} značky` : `${n} značek`);

export class SceneBreakdown {
  isOpen = false;
  private lastKey = '';
  /** A change came while a name was being written. */
  private pending = false;
  /** The names written into „Přidat položku…“ of the scenes, not added yet (kept when the panel is drawn), and their project. */
  private newNames: { project: Project; of: Map<string, string> } | null = null;
  /** Whether such a name is written and not added. */
  get unsent(): boolean {
    return this.newNames?.project === this.host.project() && [...this.newNames.of.values()].some((n) => !!n.trim());
  }
  /** … and the category chosen for them. */
  private newCats = new Map<string, string>();
  /** The names written and not added, by their scenes. */
  drafts(): [string, { t: string; c?: string }][] {
    if (!this.unsent) return [];
    return [...this.newNames!.of].flatMap(([scene, t]) => (t.trim() ? [[scene, { t, ...(this.newCats.has(scene) ? { c: this.newCats.get(scene)! } : {}) }]] : []));
  }
  /** One kept in the device is back in its field (#827). False = another one is being written there. */
  putDraft(scene: string, d: { t: string; c?: string }): boolean {
    const project = this.host.project();
    if (this.newNames?.project !== project) this.newNames = { project, of: new Map() };
    const had = this.newNames.of.get(scene);
    if (had?.trim()) return had === d.t;
    this.newNames.of.set(scene, d.t);
    if (d.c) this.newCats.set(scene, d.c);
    const form = !this.anew && this.drawnScene === scene ? this.panel.querySelector<HTMLFormElement>('.bd-add') : null;
    if (form) {
      form.querySelector('input')!.value = d.t;
      const cat = form.querySelector('select')!;
      if (d.c && [...cat.options].some((o) => o.value === d.c)) {
        cat.value = d.c;
        cat.dispatchEvent(new Event('change', { bubbles: true })); // (what is offered goes by it)
      }
    }
    return true;
  }
  /** Its scene is gone: kept elsewhere from now on (unsent.ts). */
  dropDraft(scene: string) {
    this.newNames?.of.delete(scene);
    this.newCats.delete(scene);
    const field = this.fieldOf(scene);
    if (field) field.value = '';
  }
  /** The field of `scene` on the screen. */
  private fieldOf(scene: string): HTMLInputElement | null {
    return !this.anew && this.drawnScene === scene ? this.panel.querySelector<HTMLInputElement>('.bd-add input') : null;
  }
  /** The user is in the field of `scene` now. */
  writingTo(scene: string): boolean {
    const field = this.fieldOf(scene);
    return !!field && field === document.activeElement;
  }
  /** A project was opened: the names go with the previous one (stay when it is the `same` one again). */
  projectChanged(same: boolean) {
    if (same) return void (this.newNames &&= { ...this.newNames, project: this.host.project() });
    this.newNames = null;
    this.newCats.clear();
    draftChanged();
    const field = this.panel.querySelector<HTMLInputElement>('.bd-add input');
    if (!field) return;
    field.blur(); // (written on in it, the name would go to a scene of the previous project)
    this.anew = true;
  }
  /** The form drawn is the previous project's (its name too): drawn again, even if the scenes look the same. */
  private anew = false;
  /** Suggested marks waiting for a confirmation: of a scene, or of the whole script (`scope` null). */
  private sugg: { project: Project; scope: string | null; list: Suggestion[]; on: boolean[] } | null = null;

  constructor(
    private panel: HTMLElement,
    private host: BreakdownHost,
  ) {
    // A key held on „×“ never goes on to the button that got the focus after it.
    panel.addEventListener('keydown', (e) => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target instanceof HTMLButtonElement) e.preventDefault();
    });
    // What waited for a field: drawn once it is left (#653).
    panel.addEventListener('focusout', () => setTimeout(() => this.pending && this.refresh(), 0));
  }

  open(v: boolean) {
    this.isOpen = v;
    this.host.showPanel(v);
    this.lastKey = '';
    if (!v) return;
    this.anew = false;
    this.dropSugg();
    this.render();
  }

  toggle() {
    this.open(!this.isOpen);
  }

  /** Called on caret moves and data changes; re-renders only when something relevant changed. */
  refresh(force = false) {
    if (!this.isOpen) return;
    if (force || this.anew) return this.draw(true);
    // Typing in the panel is never disturbed: it is drawn around the field (#696); a button with the focus is no
    // reason to show what is no more (#653). Never under a click or a menu opened from the panel.
    this.pending = true;
    afterClick(() => this.pending && this.isOpen && this.draw(false));
  }

  /** The scene drawn in the panel – by `open()` too: its first change is already of the same scene (#713). */
  private drawnScene = '';

  private writing(): boolean {
    const a = typingTarget(); // (the palette open over the field counts – #535)
    return !!a && this.panel.contains(a) && a.matches('input:not([type="checkbox"]), select');
  }

  /** Suggestions are for their project and scene: another one drops them (never marked elsewhere). */
  private dropSugg() {
    const scene = this.host.scenes()[this.host.currentScene()];
    if (this.sugg && (this.sugg.project !== this.host.project() || (this.sugg.scope && this.sugg.scope !== scene?.id))) this.sugg = null;
  }

  private draw(force: boolean) {
    this.pending = this.anew = false;
    const p = this.host.project();
    const scene = this.host.scenes()[this.host.currentScene()];
    const b = p.bible;
    this.dropSugg();
    const key = JSON.stringify([
      this.host.modeActive(),
      this.host.readOnly(),
      b.cats ?? [],
      duplicateGroups(b).map((g) => g.map((e) => e.id)),
      this.sugg ? [this.sugg.scope, this.sugg.list.length] : null,
      scene
        ? [
            scene.id,
            scene.label,
            scene.heading,
            scene.characters,
            scene.color,
            p.plotLines.find((l) => l.id === scene.color) ?? null,
            sceneItems(p, scene).map((i) => [i.entity.id, i.entity.name, i.entity.images[0]?.length ?? 0, i.cat, i.linked, i.marks, i.detected]),
            detectInScene(scene, b, 'character').unknown,
            detectInScene(scene, b, 'location').unknown,
            sceneDays(p, scene.id).map((d) => [d.id, d.n, d.date]),
            sceneShotCount(p, scene.id),
          ]
        : 'none',
    ]);
    if (!force && key === this.lastKey) return;
    this.lastKey = key;
    const scene0 = this.drawnScene;
    if (!force && this.writing()) {
      // (Another scene now: the name is written for the one drawn – once it is left.)
      if (scene0 === (scene?.id ?? '') && this.drawAround()) return;
      this.lastKey = '';
      this.pending = true;
      return;
    }
    const back = holdScroll(this.panel, '.bd-body', '.bd-section');
    // The focus back on the same button, or on the panel when it is gone.
    const a = document.activeElement;
    const all = () => [...this.panel.querySelectorAll<HTMLElement>('button, input')];
    const name = (x: Element) => `${x.className}|${x.getAttribute('aria-label') ?? x.textContent}`;
    // (Not after the mode's button: its keys are the script's.)
    const inside = a instanceof HTMLElement && a !== this.panel && this.panel.contains(a) && !(force && a.classList.contains('bd-mode-btn'));
    const same = () => all().filter((x) => name(x) === name(a!));
    const at = inside ? same().indexOf(a) : -1;
    const f = inside && writtenIn(a) ? noteFocus() : null;
    this.render();
    if (scene0 === this.drawnScene) back();
    if (!inside || giveBack(f)) return;
    const to = same()[at];
    if (to) to.focus({ preventScroll: true });
    else focusView(this.panel, 'Rozpis scény');
  }

  /** Drawn around the field being written in; false = it has no place in the new drawing. */
  private drawAround(): boolean {
    const back = holdScroll(this.panel, '.bd-body', '.bd-section');
    const fresh = h('div');
    this.render(fresh);
    const choice = fresh.querySelector<HTMLSelectElement>('.bd-add-cat');
    const names = [...(fresh.querySelector('.bd-add datalist')?.cloneNode(true).childNodes ?? [])];
    if (!redrawKeeping(this.panel, fresh)) return false;
    // The form is kept whole: its categories and names are the new ones.
    const cat = this.panel.querySelector<HTMLSelectElement>('.bd-add-cat');
    if (cat && choice && cat !== choice) {
      if (cat.innerHTML !== choice.innerHTML) {
        const value = cat.value;
        cat.replaceChildren(...choice.childNodes);
        cat.value = value;
        if (cat.selectedIndex < 0) cat.selectedIndex = 0;
      }
      this.panel.querySelector('.bd-add datalist')?.replaceChildren(...names);
    }
    back();
    return true;
  }

  /** Suggested marks of the whole script (the palette's „Navrhnout značky rozpisu“). */
  suggestAll() {
    if (!this.isOpen) this.open(true);
    this.suggest(null);
  }

  private suggest(scope: string | null) {
    const project = this.host.project();
    const list = suggestMarks(project, this.host.scenes(), scope);
    if (!list.length) {
      this.sugg = null;
      this.host.say(scope ? 'V této scéně nic dalšího k označení nenacházím.' : 'Ve scénáři nic dalšího k označení nenacházím.');
    } else this.sugg = { project, scope, list, on: list.map(suggestionChecked) };
    this.refresh(true);
    // (Asked for: they are seen, whatever the panel was scrolled to.)
    this.panel.querySelector('.bd-sugg')?.scrollIntoView({ block: 'nearest' });
  }

  private step(f: (p: Project) => boolean): boolean {
    const ok = this.host.step(f);
    this.refresh(true);
    return ok;
  }

  private render(p = this.panel) {
    const ro = this.host.readOnly();
    const scene = this.host.scenes()[this.host.currentScene()];
    if (p === this.panel) this.drawnScene = scene?.id ?? '';
    const head = h('div', 'sn-head');
    head.append(h('strong', '', 'Rozpis scény'), h('span', 'spacer'));
    if (!ro) {
      const mode = btn('btn bd-mode-btn', 'Režim rozpisu');
      mode.setAttribute('aria-pressed', String(this.host.modeActive()));
      mode.title = 'Režim rozpisu: označený text ve scéně přiřadíte ke kategorii klávesou (1–9, 0, písmena). Psaní je v něm vypnuté, Esc ho ukončí. Také v paletě (Ctrl+K).';
      mode.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the script's selection
      mode.addEventListener('click', () => this.host.toggleMode());
      head.append(mode);
    }
    const close = btn('btn icon panel-close', '×', 'Zavřít panel (Esc)');
    close.addEventListener('click', () => this.open(false));
    head.append(close);
    const out: HTMLElement[] = [head];
    if (this.host.modeActive() && !ro) out.push(this.keys());
    if (!scene) {
      out.push(h('p', 'sn-empty', 'Klikněte do scény ve scénáři – tady se zobrazí její postavy, lokace, rekvizity a další položky rozpisu.'));
      const body = h('div', 'bd-body');
      if (this.sugg) body.append(this.suggestions());
      body.append(...this.dupes(), this.exportRow(null));
      out.push(body);
      p.replaceChildren(...out);
      return;
    }
    const title = h('div', 'bd-title');
    title.append(h('span', 'bd-num', scene.label), h('strong', '', scene.heading));
    // The scene's plot line (#195; chosen on the Nástěnka / in the panel of scenes) – shown, never edited here.
    const line = scenePlotLine(scene, this.host.project().plotLines);
    if (line) {
      const tag = h('span', 'bd-line', line.name || 'Dějová linka');
      tag.style.setProperty('--c', line.color);
      tag.title = `Dějová linka scény: ${line.name || 'Dějová linka'}`;
      tag.setAttribute('aria-label', tag.title);
      title.append(tag);
    }
    out.push(title);
    const body = h('div', 'bd-body');
    const days = sceneDays(this.host.project(), scene.id);
    if (days.length) body.append(this.daysRow(scene.label, days));
    if (this.host.openShots) body.append(this.shotsRow(scene.id, scene.label));
    body.append(this.items(scene));
    if (!ro) {
      const unknown = this.unknown(scene);
      if (unknown) body.append(unknown);
      body.append(this.addForm(scene));
      if (this.sugg) body.append(this.suggestions());
      else {
        const s = btn('btn', 'Navrhnout značky ve scéně');
        s.title = 'Najde ve scéně položky z Bible a běžné produkční výrazy (auto, pistole, déšť…) – nic neoznačí bez vašeho potvrzení';
        s.addEventListener('click', () => this.suggest(scene.id));
        body.append(s);
      }
    }
    body.append(...this.dupes(), this.exportRow(scene));
    if (!ro) {
      const all = btn('btn', 'Propojit vše detekované v celém scénáři');
      all.title = 'Vytvoří chybějící postavy a lokace v Bibli a přiřadí je ke všem scénám, kde se vyskytují';
      all.addEventListener('click', () => {
        let r = { created: 0, linked: 0 };
        this.step((q) => {
          r = linkAllDetected(q.bible, this.host.scenes());
          return r.created + r.linked > 0;
        });
        this.host.say(`Přidáno do Bible: ${r.created}, nových přiřazení ke scénám: ${r.linked}.`);
      });
      body.append(all);
    }
    out.push(body);
    p.replaceChildren(...out);
  }

  /** The categories with their keys (the mode is on): a click tags the script's selection. */
  private keys(): HTMLElement {
    const bible = this.host.project().bible;
    const box = h('div', 'bd-keys');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Kategorie rozpisu – označený text přiřadíte klávesou nebo tlačítkem');
    for (const c of allCats(bible)) {
      const wrap = h('span', 'bd-key');
      const b = btn('bd-key-btn', '');
      b.append(dot(c.color), document.createTextNode(c.label));
      if (c.key) b.append(h('kbd', '', c.key));
      b.title = `Přiřadit označený text ke kategorii ${c.label}${c.key ? ` (klávesa ${c.key})` : ''}`;
      b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the script's selection
      b.addEventListener('click', () => this.host.tag(c.id));
      wrap.append(b);
      if (c.custom) {
        const x = btn('bd-chip-x', '×', `Odebrat vlastní kategorii ${c.label}`);
        x.title = 'Odebrat vlastní kategorii (její položky se vrátí do kategorie podle druhu)';
        x.addEventListener('click', () => this.step((q) => removeCustomCat(q.bible, c.id)));
        wrap.append(x);
      }
      box.append(wrap);
    }
    const add = btn('bd-key-btn add', '+ Vlastní kategorie…');
    add.addEventListener('click', () => {
      const here = holdsHere((t) => this.host.say(t), () => this.host.readOnly());
      void this.host.prompt('Vlastní kategorie rozpisu', 'Název kategorie', '', 'Přidat').then((name) => {
        if (name === null || !here()) return;
        let made = false;
        this.step((q) => {
          const before = q.bible.cats?.length ?? 0;
          const c = addCustomCat(q.bible, name);
          made = (q.bible.cats?.length ?? 0) > before;
          if (!c) this.host.say('Kategorii nejde přidat (prázdný název, nebo už je jich 40).');
          return made;
        });
      });
    });
    box.append(add);
    return box;
  }

  /** The scene's items by category. */
  private items(scene: SceneInfo): HTMLElement {
    const p = this.host.project();
    const items = sceneItems(p, scene);
    const wrap = h('div', 'bd-cats');
    if (!items.length) {
      wrap.append(h('p', 'muted small', 'Nic rozepsáno. Přiřaďte položky níže, nebo zapněte režim rozpisu a označte je v textu scény.'));
      return wrap;
    }
    for (const c of allCats(p.bible)) {
      const list = items.filter((i) => i.cat === c.id);
      if (!list.length) continue;
      const sec = h('section', 'bd-section');
      const h3 = h('h3');
      h3.append(dot(c.color), document.createTextNode(`${c.label} (${list.length})`));
      sec.append(h3);
      const chips = h('div', 'bd-chips');
      for (const it of list) chips.append(this.chip(scene, it));
      sec.append(chips);
      wrap.append(sec);
    }
    return wrap;
  }

  private chip(scene: SceneInfo, it: SceneItem): HTMLElement {
    const e = it.entity;
    const ro = this.host.readOnly();
    const c = h('span', 'bd-chip');
    const open = btn('bd-chip-open', '');
    open.append(avatar(e, 'bible-avatar small'), document.createTextNode(e.name || 'Bez jména'));
    if (it.marks) open.append(h('span', 'bd-chip-n', `${it.marks}×`));
    const why = [it.linked ? 'přiřazeno ke scéně' : '', it.marks ? `${marksWord(it.marks)} v textu` : '', it.detected ? (e.kind === 'location' ? 'ze záhlaví scény' : 'z replik scény') : ''].filter(Boolean).join(', ');
    open.title = `${why} – otevřít v Bibli`;
    open.addEventListener('click', () => this.host.openInBible(e.id));
    c.append(open);
    const more = btn('bd-chip-x', '⋯', `Možnosti položky ${e.name}`);
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, this.chipMenu(scene, it), { opener: more, label: e.name });
    });
    c.append(more);
    if (!ro && (it.linked || it.marks)) {
      const x = btn('bd-chip-x', '×', `Odebrat ${e.name} ze scény`);
      x.title = it.marks ? 'Odebrat ze scény (i značky v jejím textu)' : 'Odebrat ze scény';
      x.addEventListener('click', () => this.step((q) => removeFromScene(q, scene, e.id)));
      c.append(x);
    }
    return c;
  }

  /** The menu of an item: open, another category, merge with another item, remove from the scene. */
  private chipMenu(scene: SceneInfo, it: SceneItem): MenuItem[] {
    const p = this.host.project();
    const e = it.entity;
    const ro = this.host.readOnly();
    const others = p.bible.entities
      .filter((x) => x.kind === e.kind && x.id !== e.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'cs'))
      .slice(0, 40);
    return [
      { label: 'Otevřít v Bibli', action: () => this.host.openInBible(e.id) },
      {
        label: 'Změnit kategorii',
        disabled: ro,
        submenu: allCats(p.bible).map((c) => ({ label: c.id === it.cat ? `✓ ${c.label}` : c.label, disabled: c.id === it.cat, action: () => this.step((q) => setCategory(q.bible, e.id, c.id)) })),
      },
      {
        label: 'Sloučit s…',
        disabled: ro || !others.length,
        submenu: others.map((o) => ({
          label: o.name || 'Bez jména',
          action: () => {
            if (this.step((q) => mergeEntities(q, e.id, o.id))) this.host.say(o.src && !e.src ? `„${e.name}“ sloučeno do „${o.name}“ ze série (jména jako aliasy, scény, značky a odkazy). Vrátíte přes Zpět (Ctrl+Z).` : `„${o.name}“ sloučeno do „${e.name}“ (jména jako aliasy, scény, značky a odkazy). Vrátíte přes Zpět (Ctrl+Z).`);
            else if (e.src || o.src) this.host.say(SEASON_MERGE_MSG);
          },
        })),
      },
      { label: '', separator: true },
      {
        label: 'Odebrat ze scény',
        danger: true,
        disabled: ro || !(it.linked || it.marks),
        action: () => this.step((q) => removeFromScene(q, scene, e.id)),
      },
    ];
  }

  /** Characters of the cues and the heading's location not in the Bible yet. */
  private unknown(scene: SceneInfo): HTMLElement | null {
    const sugg: HTMLElement[] = [];
    for (const kind of ['character', 'location'] as const) {
      for (const n of detectInScene(scene, this.host.project().bible, kind).unknown) {
        const s = btn('bible-chip add new', `+ ${n} (nová v Bibli)`, `Vytvořit ${n} v Bibli a přiřadit ke scéně`);
        s.addEventListener('click', () =>
          this.step((q) => {
            const e = newEntity(kind, titleCase(n), { aliases: [n] });
            q.bible.entities.push(e);
            link(q.bible, scene.id, e.id);
            return true;
          }),
        );
        sugg.push(s);
      }
    }
    if (!sugg.length) return null;
    const box = h('div', 'bd-suggest');
    box.append(h('span', 'muted small', 'Ve scénáři:'), ...sugg);
    return box;
  }

  /** Quick add: a category and a name (an existing item of its kind, or a new one in the Bible). */
  private addForm(scene: SceneInfo): HTMLElement {
    const bible = this.host.project().bible;
    const form = h('form', 'bd-add');
    form.dataset.together = ''; // (the name goes with its category – redraw.ts)
    const cat = h('select', 'bible-input bd-add-cat');
    cat.setAttribute('aria-label', 'Kategorie nové položky');
    for (const c of allCats(bible)) cat.append(opt(c.label, c.id));
    cat.value = this.lastCat;
    if (cat.selectedIndex < 0) cat.selectedIndex = 0;
    const input = h('input', 'bible-input');
    input.placeholder = 'Přidat položku…';
    input.setAttribute('aria-label', 'Název položky');
    const project = this.host.project();
    if (this.newNames?.project !== project) this.newNames = { project, of: new Map() };
    const names = this.newNames.of;
    input.value = names.get(scene.id) ?? '';
    const own = input.value.trim() ? this.newCats.get(scene.id) : undefined;
    if (own && [...cat.options].some((o) => o.value === own)) cat.value = own;
    const written = () => {
      names.set(scene.id, input.value);
      this.newCats.set(scene.id, cat.value);
      draftChanged();
    };
    input.addEventListener('input', written);
    const dl = h('datalist');
    dl.id = 'bd-add-list';
    const fill = () => {
      const now = this.host.project().bible;
      const kind = catInfo(cat.value, now)?.kind ?? 'prop';
      dl.replaceChildren(...now.entities.filter((x) => x.kind === kind && !isLinked(now, scene.id, x.id)).map((x) => opt(x.name)));
    };
    fill();
    cat.addEventListener('change', () => {
      this.lastCat = cat.value;
      fill();
      if (input.value.trim()) written();
    });
    input.setAttribute('list', dl.id);
    const add = btn('btn', 'Přidat');
    add.type = 'submit';
    form.append(cat, input, dl, add);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const name = stripInvisible(input.value).trim(); // D-120
      if (!name) return;
      const catId = cat.value;
      this.lastCat = catId;
      names.delete(scene.id);
      draftChanged();
      this.step((q) => {
        const c = catInfo(catId, q.bible);
        if (!c) return false;
        let e = findByName(q.bible, c.kind, name);
        if (!e) {
          e = newEntity(c.kind, name, { bd: catId });
          q.bible.entities.push(e);
        }
        return link(q.bible, scene.id, e.id) || true;
      });
      // Keep typing: focus the same field again after the re-render.
      requestAnimationFrame(() => this.panel.querySelector<HTMLInputElement>('input[list="bd-add-list"]')?.focus());
    });
    return form;
  }
  private lastCat = 'props';

  /** Suggested marks with check boxes: „Označit vybrané“ marks them in one step. */
  private suggestions(): HTMLElement {
    const s = this.sugg!;
    const bible = this.host.project().bible;
    const box = h('section', 'bd-section bd-sugg');
    box.append(h('h3', '', s.scope ? `Návrhy značek ve scéně (${s.list.length})` : `Návrhy značek v celém scénáři (${s.list.length})`));
    const sceneLabel = new Map(this.host.scenes().map((x) => [x.id, x.label] as const));
    if (s.list.some((x) => !suggestionChecked(x))) box.append(h('p', 'small bd-sugg-hint', 'Návrhy ze slovníku nejsou předem zaškrtnuté – zaškrtněte jen ty, které sedí.'));
    const list = h('ul', 'bd-sugg-list');
    s.list.forEach((x, i) => {
      const li = h('li');
      const lab = h('label');
      const cb = h('input');
      cb.type = 'checkbox';
      cb.checked = s.on[i];
      cb.addEventListener('change', () => (s.on[i] = cb.checked));
      const c = catInfo(x.cat, bible);
      lab.append(cb, dot(c?.color ?? '#9e9e9e'), document.createTextNode(`„${x.quote}“ → ${c?.label ?? ''}: ${x.name}${x.entityId ? '' : ' (nová)'}${s.scope ? '' : ` · sc. ${sceneLabel.get(x.sceneId) ?? ''}`}`));
      li.append(lab);
      list.append(li);
    });
    const row = h('div', 'bd-sugg-row');
    const ok = btn('btn primary', 'Označit vybrané');
    ok.addEventListener('click', () => {
      const chosen = s.list.filter((_, i) => s.on[i]);
      let n = 0;
      this.sugg = null;
      // Only where the text is still the suggested one (it may have been edited meanwhile).
      this.step((q) => (n = acceptSuggestions(q.bible, chosen.filter((x) => q.blocks.find((b) => b.id === x.blockId)?.text.slice(x.start, x.end) === x.quote))) > 0);
      this.host.say(n ? `Označeno ${marksWord(n)}. Vrátíte přes Zpět (Ctrl+Z).` : 'Nic neoznačeno.');
    });
    const none = btn('btn', 'Zrušit');
    none.addEventListener('click', () => {
      this.sugg = null;
      this.refresh(true);
    });
    row.append(ok, none);
    box.append(list, row);
    return box;
  }

  /** Possible duplicates in the Bible (same name / alias up to case, diacritics and word forms). */
  private dupes(): HTMLElement[] {
    const groups = duplicateGroups(this.host.project().bible);
    if (!groups.length || this.host.readOnly()) return [];
    const sec = h('section', 'bd-section bd-dupes');
    sec.append(h('h3', '', `Možné duplicity (${groups.length})`));
    for (const g of groups.slice(0, 10)) {
      const row = h('div', 'bd-suggest');
      row.append(h('span', 'small', g.map((e) => e.name || 'Bez jména').join(' · ')));
      const m = btn('btn', `Sloučit do „${g[0].name}“`);
      m.title = 'Ostatní položky skupiny se sloučí do první: jejich jména budou aliasy, převezme jejich scény, značky a odkazy';
      m.addEventListener('click', () => {
        if (this.step((q) => g.slice(1).map((x) => mergeEntities(q, g[0].id, x.id)).some(Boolean))) this.host.say(`Sloučeno do „${g[0].name}“. Vrátíte přes Zpět (Ctrl+Z).`);
        else if (g.some((x) => x.src)) this.host.say(SEASON_MERGE_MSG);
      });
      row.append(m);
      sec.append(row);
    }
    return [sec];
  }

  /** The breakdown sheet: PDF and CSV of this scene or of the whole script. */
  private exportRow(scene: SceneInfo | null): HTMLElement {
    const row = h('p', 'bd-export');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'List rozpisu');
    row.append('List rozpisu: ');
    const add = (text: string, label: string, f: () => void) => {
      const b = btn('stats-link', text, label);
      b.addEventListener('click', f);
      row.append(b);
    };
    if (scene) {
      add('PDF', `List rozpisu scény ${scene.label} – PDF`, () => this.host.exportSheet('pdf', scene.id));
      row.append(' · ');
      add('CSV', `List rozpisu scény ${scene.label} – CSV`, () => this.host.exportSheet('csv', scene.id));
      row.append(' · celý scénář: ');
    }
    add('PDF', 'List rozpisu celého scénáře – PDF', () => this.host.exportSheet('pdf', null));
    row.append(' · ');
    add('CSV', 'List rozpisu celého scénáře – CSV', () => this.host.exportSheet('csv', null));
    return row;
  }

  /** How many shots the scene has – leads to them in the Záběry workspace (#271). */
  private shotsRow(sceneId: string, label: string): HTMLElement {
    const n = sceneShotCount(this.host.project(), sceneId);
    const row = h('p', 'bd-days');
    row.append(`Záběry: ${n === 0 ? 'žádné' : n} `);
    const add = !n && !this.host.readOnly();
    const b = btn('stats-link', add ? 'přidat' : 'ukázat');
    b.title = `Záběry scény ${label} v pracovišti Záběry (Alt+8)`;
    b.setAttribute('aria-label', `${add ? 'Přidat' : 'Ukázat'} záběry scény ${label} v pracovišti Záběry`);
    b.addEventListener('click', () => this.host.openShots?.(sceneId));
    row.append(b);
    return row;
  }

  /** The shooting days the scene is planned on – each leads to the day in Natáčení (D-129). */
  private daysRow(label: string, days: SceneDay[]): HTMLElement {
    const row = h('p', 'bd-days');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', `Natáčecí dny scény ${label}`);
    row.append('Natáčení: ');
    days.forEach((d, i) => {
      if (i) row.append(', ');
      const b = btn('stats-link', `Den ${d.n}${d.date ? ` (${shortDate(d.date)})` : ''}`);
      b.title = `Ukázat den ${d.n} se scénou ${label} v Natáčení`;
      b.setAttribute('aria-label', `Den ${d.n}${d.date ? `, ${longDate(d.date)}` : ''} – ukázat v Natáčení`);
      b.addEventListener('click', () => reveal({ kind: 'day', id: d.id }, 'schedule'));
      row.append(b);
    });
    return row;
  }
}

interface SceneDay {
  id: string;
  /** 1-based number of the day in the schedule. */
  n: number;
  date: string;
}

/** Shooting days that contain a strip of the scene, in schedule order. */
export function sceneDays(p: Project, sceneId: string): SceneDay[] {
  const out: SceneDay[] = [];
  p.schedule.days.forEach((d, i) => {
    if (d.items.some((it) => it.sceneId === sceneId)) out.push({ id: d.id, n: i + 1, date: d.date });
  });
  return out;
}

function longDate(iso: string): string {
  const d = new Date(iso + 'T12:00:00');
  return isNaN(+d) ? iso : d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'long', year: 'numeric' });
}

function shortDate(iso: string): string {
  const d = new Date(iso + 'T12:00:00');
  return isNaN(+d) ? iso : d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' });
}

/** Shots of a scene (#271). */
export function sceneShotCount(p: Project, sceneId: string): number {
  return (p.shots ?? []).filter((s) => s.sceneId === sceneId).length;
}
