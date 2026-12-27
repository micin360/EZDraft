/**
 * The Záběry workspace (#271, D-144): scenes on the left, the shots of the chosen scene on the right as a
 * table or as a storyboard (frames with images). Every edit is a step of the workspace's own history
 * (Zpět / Znovu, `ShotHistory`); typing into one field is one step until a pause.
 *
 * Keys (in the workspace; also in the tooltips and in Soubor ▾): Ctrl/⌘+Enter new shot, Alt+↑ / Alt+↓ move
 * the shot, Alt+Delete delete it, Alt+PageUp / Alt+PageDown previous / next scene, Ctrl/⌘+Shift+B table /
 * storyboard, Ctrl/⌘+P PDF of what is shown, Ctrl/⌘+Z / Ctrl/⌘+Shift+Z Zpět / Znovu (outside a field).
 */
import type { LostEdit } from './goneedit';
import { SHOT_ANGLES, SHOT_DESC_MAX, SHOTS_MAX, SHOT_SIZES, type Project, type Shot } from './types';
import type { SceneInfo } from './scenes';
import {
  addShot,
  assignShot,
  deleteShot,
  moveShot,
  MOVE_SUGGESTIONS,
  orphanShots,
  setOrphanMode,
  ShotHistory,
  shotEntries,
  shotGroups,
  shotNumbers,
  shotsFull,
  shotsOf,
  type ShotEntries,
} from './shots';
import { shotCsv, shotRows, shotTableDocs, storyboardDocs, type ShotScope } from './shotreport';
import { printPages } from './printpages';
import { notify, saveTextFile } from './fileio';
import { errText } from './local/access';
import { holdsHere } from './askdelete';
import { pickImages } from './images';
import { showableImage } from './imagedata';
import { withoutMarkers } from './conflicts';
import { getSetting, setSetting } from './settings';
import { showContextMenu, type MenuItem } from './contextmenu';
import { typingTarget } from './focusreturn';
import { fieldPlace, followProject } from './livefield';
import { holdScroll, redrawBar, redrawKeeping } from './redraw';
import { drawnFrom } from './sameparts';
import { afterClick, focusView, LeftBehind, onceLeft } from './leftbehind';
import { stripInvisible } from './shorttext';
import { shortcutLetter } from './keys';
import { pageKeyFree } from './workspaces';

export interface ShotViewHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** The shot list changed (saved, synchronised). */
  change(): void;
  readOnly(): boolean;
  /** Zpět / Znovu skipped a step: a collaborator changed it meanwhile. */
  skipped(): void;
  /** The scene in the script (Editor). */
  openScene(sceneId: string): void;
  /** A short message (a shot deleted …). */
  say(text: string): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
}

/** The key hints (one place: tooltips, menu, tests). */
export const SHOT_KEYS = {
  add: 'Ctrl+Enter',
  up: 'Alt+↑',
  down: 'Alt+↓',
  del: 'Alt+Delete',
  prevScene: 'Alt+PageUp',
  nextScene: 'Alt+PageDown',
  mode: 'Ctrl+Shift+B',
  print: 'Ctrl+P',
} as const;

/** Which shot command a key press is (null = not ours). Pure: tested in Node. */
export function shotKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean }):
  | 'add'
  | 'up'
  | 'down'
  | 'del'
  | 'prevScene'
  | 'nextScene'
  | 'mode'
  | 'undo'
  | 'redo'
  | null {
  if (e.isComposing) return null;
  const mod = e.ctrlKey || e.metaKey;
  // Zpět / Znovu of the workspace (onKey leaves them to a text field: its own text undo, D-144). The key
  // labelled Z / Y, also on a Czech QWERTZ keyboard (D-134); never with Alt / AltGr.
  if (mod && !e.altKey) {
    const l = shortcutLetter({ key: e.key, code: e.code ?? '' });
    if (l === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (l === 'y' && !e.shiftKey) return 'redo';
  }
  if (mod && !e.altKey && !e.shiftKey && e.key === 'Enter') return 'add';
  if (mod && e.shiftKey && !e.altKey && (e.code === 'KeyB' || e.key.toLowerCase() === 'b')) return 'mode';
  if (e.altKey && !mod && !e.shiftKey) {
    if (e.key === 'ArrowUp') return 'up';
    if (e.key === 'ArrowDown') return 'down';
    if (e.key === 'Delete') return 'del';
    if (e.key === 'PageUp') return 'prevScene';
    if (e.key === 'PageDown') return 'nextScene';
  }
  return null;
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
  if (label) {
    b.setAttribute('aria-label', label);
    b.title = label;
  }
  return b;
}

/** An <option> (built, not `new Option`: works in every DOM). */
function opt(text: string, value = text): HTMLOptionElement {
  const o = document.createElement('option');
  o.textContent = text;
  o.value = value;
  return o;
}

const count = (n: number) => `${n} ${n === 1 ? 'záběr' : n >= 2 && n <= 4 ? 'záběry' : 'záběrů'}`;
/** The scene key of the group of shots without a scene. */
const ORPHANS = '\u0000orphans';

/** What only holds other things: of the shots changed elsewhere just the scenes and shots that changed are new (#725). */
const PARTS = '.shots-layout, .shots-scenes, .shots-main, .shots-table-wrap, .shots-table, tbody, .shots-board';

export class ShotView {
  readonly history = new ShotHistory();
  private visible = false;
  private pending = false;
  /** The chosen scene's id (ORPHANS = shots without a scene); null = the first one. */
  private selected: string | null = null;
  private datalistId = 'shot-moves';
  /** The shot last focused (menu commands act on it when the focus left for the menu). */
  private lastShot: string | null = null;
  /** A shot deleted by a collaborator under the caret (#620). */
  private left: LeftBehind;

  constructor(
    private root: HTMLElement,
    private host: ShotViewHost,
    private bar?: HTMLElement,
  ) {
    root.classList.add('shots');
    this.left = new LeftBehind({
      root,
      items: () => root.querySelectorAll<HTMLElement>('[data-shot]'),
      key: (x) => `shot:${x.dataset.shot}`,
      there: (_kind, id) => shotsOf(this.host.project()).some((s) => s.id === id),
      project: () => this.host.project(),
      draw: () => {
        this.history.seal();
        this.render();
      },
      home: () => focusView(root, 'Záběry'),
    });
    root.addEventListener('keydown', (e) => this.onKey(e));
    // The focus outside the workspace's fields (the page after Alt+8 or a click on a heading, the bar's
    // buttons): its keys still work while it is shown (#304); never in another field, a dialog, a menu or the hub.
    document.addEventListener('keydown', (e) => this.onPageKey(e));
    root.addEventListener('focusin', () => {
      const id = this.focusedShot();
      if (id) this.lastShot = id;
    });
    root.addEventListener('focusout', () =>
      setTimeout(() => {
        // The palette open over a field: still in it (#535).
        const left = () => {
          const a = typingTarget();
          return !a || !this.root.contains(a) || !a.matches('input, textarea, select');
        };
        if (!left()) return;
        this.history.seal();
        // What waited for a field of a deleted shot.
        if (this.pending) this.refresh();
      }, 0),
    );
  }

  get mode(): 'table' | 'board' {
    return getSetting('shotsMode');
  }

  /** Another project: its own history, its first scene. */
  load() {
    this.history.clear();
    this.selected = null;
    if (this.visible) this.render();
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.render();
  }

  /** Data changed elsewhere (the script, sync): shown at once, what has the focus stays as it is (#696, D-246). */
  refresh() {
    if (!this.visible) return;
    this.pending = true;
    // A field just left: once the focus is where it goes (#636).
    if (onceLeft(this.root, () => this.refresh())) return;
    if (this.left.mark()) return;
    // Never under the button being pressed or an open menu.
    // (Marked once more: a field gets the focus back only when a menu is closed, #763.)
    afterClick(() => this.pending && this.visible && !this.left.mark() && this.render(true));
  }

  /** Shows a scene's shots (from the Rozpis scény, a conflict …). */
  focusScene(sceneId: string) {
    this.selected = sceneId;
    if (this.visible) this.render();
  }

  /** Focus on a shot (after the view is shown). */
  focusShot(id: string) {
    const s = shotsOf(this.host.project()).find((x) => x.id === id);
    if (!s) return;
    const known = this.host.scenes().some((x) => x.id === s.sceneId);
    this.selected = known ? s.sceneId : ORPHANS;
    this.render();
    this.root.querySelector<HTMLElement>(`[data-shot="${CSS.escape(id)}"] .shot-name`)?.focus();
  }

  undo() {
    if (this.host.readOnly()) return;
    this.step(this.history.undo(this.host.project()));
  }
  redo() {
    if (this.host.readOnly()) return;
    this.step(this.history.redo(this.host.project()));
  }
  private step(r: 'ok' | 'skipped' | 'none') {
    if (r === 'none') return;
    if (r === 'skipped') this.host.skipped();
    else this.host.change();
    this.render();
  }

  // ------------------------------------------------------------------ edits

  private edit(f: (p: Project) => unknown, group?: string): void {
    if (this.host.readOnly()) return;
    const p = this.host.project();
    const before: ShotEntries = shotEntries(p);
    f(p);
    this.history.record(before, p, group);
    this.host.change();
  }

  /** Edits a shot as the project has it now (a collaborator's change may have replaced the object). */
  private set(id: string, f: (s: Shot) => unknown, group?: string) {
    this.edit((p) => {
      const t = shotsOf(p).find((x) => x.id === id);
      if (t) f(t); // else deleted meanwhile: kept when the field is left (`lost`, #571)
    }, group);
  }

  /** The shot whose row / frame has the focus. */
  private focusedShot(): string | null {
    const el = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('[data-shot]') : null;
    return el && this.root.contains(el) ? el.dataset.shot! : null;
  }

  /** The scene shown (a scene id, ORPHANS, or null when there is no scene and no shot). */
  private current(): string | null {
    const scenes = this.host.scenes();
    const orphans = orphanShots(shotsOf(this.host.project()), new Set(scenes.map((s) => s.id)));
    if (this.selected === ORPHANS && orphans.length) return ORPHANS;
    if (this.selected && scenes.some((s) => s.id === this.selected)) return this.selected;
    return scenes[0]?.id ?? (orphans.length ? ORPHANS : null);
  }

  /** The project option of deleted scenes' shots (Nastavení) – a step of this history too. */
  setOrphanMode(mode: 'keep' | 'delete') {
    this.edit((p) => setOrphanMode(p, mode));
    this.refresh();
  }

  addAfter(after?: string) {
    const sc = this.current();
    if (!sc || sc === ORPHANS || this.host.readOnly()) return;
    if (shotsFull(this.host.project())) return this.host.say(`Projekt už má ${SHOTS_MAX} záběrů – víc jich mít nemůže.`);
    let made: Shot | undefined;
    this.edit((p) => (made = addShot(p, sc, after ?? undefined)));
    this.render();
    if (made) this.root.querySelector<HTMLElement>(`[data-shot="${CSS.escape(made.id)}"] .shot-name`)?.focus();
  }

  private move(id: string, dir: -1 | 1) {
    let ok = false;
    this.edit((p) => (ok = moveShot(p, id, dir)));
    if (!ok) return;
    const field = (document.activeElement as HTMLElement | null)?.dataset.field;
    this.render();
    this.root.querySelector<HTMLElement>(`[data-shot="${CSS.escape(id)}"] [data-field="${field ?? 'name'}"]`)?.focus();
  }

  private remove(id: string) {
    const nums = shotNumbers(shotsOf(this.host.project()), this.host.scenes());
    const list = shotsOf(this.host.project());
    const i = list.findIndex((s) => s.id === id);
    const sceneId = list[i]?.sceneId;
    // The focus goes to the next shot of the scene (or the previous one).
    const same = list.filter((s) => s.sceneId === sceneId);
    const k = same.findIndex((s) => s.id === id);
    const next = same[k + 1] ?? same[k - 1];
    // What is being typed is saved first: a field taken away with its shot is no text into a deleted one (#571).
    const a = document.activeElement;
    if (a instanceof HTMLElement && this.root.contains(a)) a.blur();
    this.edit((p) => deleteShot(p, id));
    this.host.say(`Záběr ${nums.get(id) ?? ''} smazán. Vrátíte ho přes Zpět (Ctrl+Z).`);
    this.render();
    const target = next ? this.root.querySelector<HTMLElement>(`[data-shot="${CSS.escape(next.id)}"] .shot-name`) : null;
    (target ?? this.root.querySelector<HTMLElement>('.shot-add'))?.focus();
  }

  private setImage(id: string) {
    const here = holdsHere((t) => this.host.say(t), () => this.host.readOnly());
    void pickImages(900, false)
      .then(([img]) => {
        if (!img || !here()) return;
        if (!shotsOf(this.host.project()).some((x) => x.id === id)) return this.host.say('Záběr mezitím někdo smazal – obrázek se nevložil.');
        this.edit((p) => {
          const s = shotsOf(p).find((x) => x.id === id);
          if (s) s.image = img;
        });
        this.render();
      })
      .catch((e) => void notify(e instanceof Error ? e.message : String(e)));
  }

  private toggleMode() {
    setSetting('shotsMode', this.mode === 'table' ? 'board' : 'table');
    const id = this.focusedShot();
    this.render();
    if (id) this.root.querySelector<HTMLElement>(`[data-shot="${CSS.escape(id)}"] .shot-name`)?.focus();
  }

  private stepScene(dir: -1 | 1) {
    const ids = this.sceneKeys();
    const cur = this.current();
    const i = cur ? ids.indexOf(cur) : -1;
    const next = ids[Math.max(0, Math.min(ids.length - 1, i + dir))];
    if (!next || next === cur) return;
    this.selected = next;
    this.render();
    this.root.querySelector<HTMLElement>('.shots-scene[aria-current="true"]')?.focus();
  }

  /** The last focused shot when it is still shown (in the scene shown). */
  private lastShotHere(): string | null {
    const id = this.lastShot;
    return id && this.root.querySelector(`[data-shot="${CSS.escape(id)}"]`) ? id : null;
  }

  private sceneKeys(): string[] {
    const scenes = this.host.scenes();
    const ids = scenes.map((s) => s.id);
    if (orphanShots(shotsOf(this.host.project()), new Set(ids)).length) ids.push(ORPHANS);
    return ids;
  }

  private onKey(e: KeyboardEvent) {
    const k = shotKey(e);
    if (!k) return;
    // In a text field Ctrl+Z is the field's own (D-144); a list (size, angle, scene) has none: the workspace's.
    if ((k === 'undo' || k === 'redo') && (e.target as Element | null)?.closest?.('input, textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    this.run(k, this.focusedShot() ?? this.lastShotHere());
  }

  private onPageKey(e: KeyboardEvent) {
    if (!this.visible || e.defaultPrevented) return;
    const t = e.target instanceof Element ? e.target : null;
    if (t && this.root.contains(t)) return; // the workspace's own listener
    const k = shotKey(e);
    // Zpět / Znovu outside the workspace: the page's (the toolbar's ↶ / ↷ route them here, D-144).
    if (!k || k === 'undo' || k === 'redo') return;
    if (!pageKeyFree(document, t as (Element & { isContentEditable?: boolean }) | null)) return;
    e.preventDefault();
    this.run(k);
  }

  /** A command of the workspace (keys, Soubor ▾ → Záběry); `id` = the shot it acts on (default: the last focused). */
  run(k: NonNullable<ReturnType<typeof shotKey>>, id: string | null = this.lastShotHere()) {
    if (k === 'undo' || k === 'redo') {
      const field = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const back = field && this.root.contains(field) ? { shot: field.closest<HTMLElement>('[data-shot]')?.dataset.shot, f: field.dataset.field } : null;
      this.history.seal();
      if (k === 'undo') this.undo();
      else this.redo();
      // The caret back into the same field of the same shot (when it is still there).
      if (back?.shot && back.f) this.root.querySelector<HTMLElement>(`[data-shot="${CSS.escape(back.shot)}"] [data-field="${back.f}"]`)?.focus();
      return;
    }
    if (k === 'mode') return this.toggleMode();
    if (k === 'prevScene') return this.stepScene(-1);
    if (k === 'nextScene') return this.stepScene(1);
    if (this.host.readOnly()) return;
    if (k === 'add') return this.addAfter(id ?? undefined);
    if (!id) return;
    if (k === 'up') this.move(id, -1);
    else if (k === 'down') this.move(id, 1);
    else if (k === 'del') this.remove(id);
  }

  // ------------------------------------------------------------------ render

  /** `around` = a change from elsewhere: what has the focus stays, all around it is drawn again (when it can't be, later). */
  private render(around = false) {
    this.pending = false;
    const ro = this.host.readOnly();
    const p = this.host.project();
    const scenes = this.host.scenes();
    const shots = shotsOf(p);
    const nums = shotNumbers(shots, scenes);
    const cur = this.current();
    const scroll = [holdScroll(this.root, '.shots-main', '[data-shot]'), holdScroll(this.root, '.shots-scenes', '[data-scene]')];
    // The focus comes back to the same control after the view is drawn again (a scene, a shot's button).
    const f = document.activeElement instanceof HTMLElement && (this.root.contains(document.activeElement) || this.bar?.contains(document.activeElement)) ? document.activeElement : null;
    const back = f ? { scene: f.dataset.scene, shot: f.closest<HTMLElement>('[data-shot]')?.dataset.shot, cls: f.classList[0] ?? '', label: f.getAttribute('aria-label') } : null;

    // Bar
    const tools = h('div', 'shots-tools');
    const add = btn('btn shot-add', '+ Záběr', `Nový záběr (${SHOT_KEYS.add})`);
    add.disabled = ro || !cur || cur === ORPHANS;
    add.addEventListener('click', () => this.addAfter(this.focusedShot() ?? undefined));
    const seg = h('div', 'seg shots-mode');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', `Zobrazení záběrů (${SHOT_KEYS.mode} přepne)`);
    for (const [m, label] of [
      ['table', 'Tabulka'],
      ['board', 'Storyboard'],
    ] as const) {
      const b = btn('btn', label, `${label} (${SHOT_KEYS.mode} přepne)`);
      b.setAttribute('aria-pressed', String(this.mode === m));
      b.addEventListener('click', () => {
        if (this.mode !== m) this.toggleMode();
      });
      seg.append(b);
    }
    const exp = btn('btn', 'Export ▾', `Export záběrů – PDF tabulky, storyboard PDF, CSV (${SHOT_KEYS.print} = PDF toho, co je zobrazené)`);
    exp.setAttribute('aria-haspopup', 'menu');
    exp.addEventListener('click', () => {
      const r = exp.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, this.exportMenu(), { opener: exp });
    });
    tools.append(add, seg, exp);

    // Scenes
    const nav = h('nav', 'shots-scenes');
    nav.setAttribute('aria-label', `Scény (${SHOT_KEYS.prevScene} / ${SHOT_KEYS.nextScene})`);
    const groups = shotGroups(shots, scenes, true);
    for (const g of groups) {
      const key = g.scene ? g.scene.id : ORPHANS;
      const b = btn('shots-scene', '');
      b.dataset.scene = key;
      if (key === cur) b.setAttribute('aria-current', 'true');
      if (g.scene) b.append(h('span', 'shots-scene-num', g.scene.label), h('span', 'shots-scene-head', g.scene.heading || 'Bez záhlaví'));
      else b.append(h('span', 'shots-scene-num', '—'), h('span', 'shots-scene-head', 'Záběry bez scény'));
      if (g.shots.length) b.append(h('span', 'shots-count', String(g.shots.length)));
      b.setAttribute('aria-label', `${g.scene ? `Scéna ${g.scene.label}: ${g.scene.heading || 'bez záhlaví'}` : 'Záběry bez scény'} – ${count(g.shots.length)}`);
      b.addEventListener('click', () => {
        this.selected = key;
        this.render();
        this.root.querySelector<HTMLElement>(`.shots-scene[data-scene="${CSS.escape(key)}"]`)?.focus();
      });
      nav.append(b);
    }
    if (!groups.length) nav.append(h('p', 'muted small', 'Scénář zatím nemá scény.'));

    // The chosen scene
    const main = h('section', 'shots-main');
    const group = groups.find((g) => (g.scene ? g.scene.id : ORPHANS) === cur);
    if (!group) {
      main.append(h('p', 'sn-empty', 'Napište ve scénáři záhlaví scény (INT. / EXT.) – tady pak ke scéně přidáte záběry.'));
    } else {
      const head = h('div', 'shots-head');
      const title = h('h2', 'shots-title', group.scene ? `Scéna ${group.scene.label} – ${group.scene.heading || 'bez záhlaví'}` : 'Záběry bez scény');
      head.append(title, h('span', 'muted small', count(group.shots.length)), h('span', 'spacer'));
      if (group.scene) {
        const open = btn('btn small-btn', 'Ukázat ve scénáři', 'Ukázat scénu v Editoru');
        const id = group.scene.id;
        open.dataset.key = `open-${id}`;
        open.addEventListener('click', () => this.host.openScene(id));
        head.append(open);
      }
      main.append(head);
      if (!group.scene)
        main.append(h('p', 'muted small', 'Scéna těchto záběrů ze scénáře zmizela. Přiřaďte je jiné scéně, nebo je smažte. (Zda se záběry mažou se scénou, nastavíte v Soubor → Nastavení.)'));
      if (!group.shots.length) {
        main.append(h('p', 'sn-empty', ro ? 'Scéna nemá žádné záběry.' : `Scéna zatím nemá záběry. Přidejte první tlačítkem „+ Záběr“ (${SHOT_KEYS.add}).`));
      } else if (this.mode === 'table') main.append(this.table(group.shots, nums, ro, !group.scene));
      else main.append(this.board(group.shots, nums, ro, !group.scene));
      main.append(this.datalist());
    }

    const layout = h('div', 'shots-layout');
    layout.append(nav, main);
    const fresh = h('div');
    fresh.append(...(this.bar ? [layout] : [tools, layout]));
    const home = () => focusView(this.root, 'Záběry');
    if (around) {
      if (this.bar) redrawBar(this.bar, tools, home);
      this.pending = !redrawKeeping(this.root, fresh, home, PARTS);
      if (this.pending) this.paintNumbers();
    } else {
      this.bar?.replaceChildren(...Array.from(tools.childNodes));
      this.root.replaceChildren(...fresh.childNodes);
    }
    this.root.classList.toggle('read-only', ro);
    for (const put of scroll) put();
    if (!around && back && !(document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement))) {
      const esc = (x: string) => CSS.escape(x);
      const el =
        (back.scene !== undefined ? this.root.querySelector<HTMLElement>(`.shots-scene[data-scene="${esc(back.scene)}"]`) : null) ??
        (back.shot && back.label ? this.root.querySelector<HTMLElement>(`[data-shot="${esc(back.shot)}"] [aria-label="${esc(back.label)}"]`) : null) ??
        (back.label ? (this.bar ?? this.root).querySelector<HTMLElement>(`[aria-label="${esc(back.label)}"]`) : null);
      el?.focus();
    }
  }

  /** Numbers only (a field of a deleted shot is written in – the rows stay). */
  private paintNumbers() {
    const nums = shotNumbers(shotsOf(this.host.project()), this.host.scenes());
    for (const el of Array.from(this.root.querySelectorAll<HTMLElement>('[data-shot]'))) {
      const n = el.querySelector('.shot-num');
      if (n) n.textContent = nums.get(el.dataset.shot!) ?? '';
    }
  }

  private datalist(): HTMLDataListElement {
    const dl = h('datalist');
    dl.id = this.datalistId;
    for (const m of MOVE_SUGGESTIONS) dl.append(opt(m));
    return dl;
  }

  /** The editable fields of a shot (shared by the table and the storyboard). */
  private fields(s: Shot, num: string, ro: boolean) {
    // Entered after a collaborator's change: the shot as it is now (#572).
    const now = () => shotsOf(this.host.project()).find((x) => x.id === s.id);
    const name = h('input', 'bible-input shot-name');
    name.dataset.field = 'name';
    name.value = s.name;
    name.placeholder = 'Název záběru';
    name.maxLength = 200;
    name.disabled = ro;
    name.setAttribute('aria-label', `Název záběru ${num}`);
    name.addEventListener('input', () => this.set(s.id, (t) => (t.name = stripInvisible(name.value)), `name:${s.id}`));
    followProject(fieldPlace(name, 'shots', s.id, 'name'), () => now()?.name);

    const select = (field: 'size' | 'angle', list: readonly { id: string; label: string; hint?: string }[], label: string) => {
      const sel = h('select', 'bible-input shot-sel');
      sel.dataset.field = field;
      sel.append(opt('—', ''));
      for (const x of list) {
        // „WS – Celek“: the English term is in the tooltip of the option.
        const o = opt(field === 'size' ? `${x.label} – ${(x.hint ?? '').replace(/\s*\(.*\)$/, '')}` : x.label, x.id);
        if (x.hint) o.title = x.hint;
        sel.append(o);
      }
      // A key of a newer version: kept and shown, never changed by just looking.
      if (s[field] && !list.some((x) => x.id === s[field])) sel.append(opt(field === 'size' ? 'Jiná' : 'Jiný', s[field]));
      sel.value = s[field];
      sel.disabled = ro;
      sel.setAttribute('aria-label', `${label} záběru ${num}`);
      sel.title = label;
      sel.addEventListener('change', () => {
        this.set(s.id, (t) => (t[field] = sel.value));
      });
      followProject(fieldPlace(sel, 'shots', s.id, field), () => now()?.[field]);
      return sel;
    };
    const size = select('size', SHOT_SIZES, 'Velikost');
    const angle = select('angle', SHOT_ANGLES, 'Úhel');

    const move = h('input', 'bible-input shot-move');
    move.dataset.field = 'move';
    move.value = s.move;
    move.placeholder = 'Pohyb';
    move.maxLength = 200;
    move.disabled = ro;
    move.setAttribute('list', this.datalistId);
    move.setAttribute('aria-label', `Pohyb kamery záběru ${num}`);
    move.title = 'Pohyb kamery (vyberte nebo napište)';
    move.addEventListener('input', () => this.set(s.id, (t) => (t.move = stripInvisible(move.value)), `move:${s.id}`));
    followProject(fieldPlace(move, 'shots', s.id, 'move'), () => now()?.move);

    const desc = h('textarea', 'bible-input shot-desc');
    desc.dataset.field = 'description';
    desc.value = s.description;
    desc.placeholder = 'Popis – co je v záběru, akce, poznámky';
    desc.rows = 2;
    desc.maxLength = SHOT_DESC_MAX;
    desc.disabled = ro;
    desc.setAttribute('aria-label', `Popis záběru ${num}`);
    desc.addEventListener('input', () => this.set(s.id, (t) => (t.description = stripInvisible(desc.value)), `desc:${s.id}`));
    followProject(fieldPlace(desc, 'shots', s.id, 'description'), () => now()?.description);
    // (`s` as shown is what a text written into it once it is deleted is compared with and named by; its picture is not.)
    const { image: _image, ...shown } = s;
    for (const [el, field] of [[name, 'name'], [move, 'move'], [desc, 'description']] as const) drawnFrom(el, shown).addEventListener('change', () => this.host.lost?.('shots', s, field, el.value));
    return { name, size, angle, move, desc };
  }

  private image(s: Shot, num: string, ro: boolean, big: boolean): HTMLElement {
    const box = h('div', big ? 'shot-frame' : 'shot-thumb');
    if (showableImage(s.image)) {
      const img = h('img');
      img.src = s.image;
      img.alt = `Obrázek záběru ${num}`;
      if (ro) box.append(img);
      else {
        const change = btn('shot-img-btn', '', `Změnit obrázek záběru ${num}`);
        change.append(img);
        change.addEventListener('click', () => this.setImage(s.id));
        const x = btn('shot-img-x', '×', `Odebrat obrázek záběru ${num}`);
        x.addEventListener('click', () => {
          this.edit((p) => {
            const t = shotsOf(p).find((y) => y.id === s.id);
            if (t) delete t.image;
          });
          this.render();
        });
        box.append(change, x);
      }
    } else if (!ro) {
      const addImg = btn('shot-img-add', '+ Obrázek', `Přidat obrázek záběru ${num} (zmenší se na 900 px)`);
      addImg.addEventListener('click', () => this.setImage(s.id));
      box.append(addImg);
    } else box.classList.add('empty');
    return box;
  }

  private actions(s: Shot, num: string, ro: boolean, orphan: boolean): HTMLElement {
    const a = h('div', 'shot-acts');
    if (ro) return a;
    const up = btn('btn icon', '↑', `Posunout záběr ${num} výš (${SHOT_KEYS.up})`);
    up.addEventListener('click', () => this.move(s.id, -1));
    const down = btn('btn icon', '↓', `Posunout záběr ${num} níž (${SHOT_KEYS.down})`);
    down.addEventListener('click', () => this.move(s.id, 1));
    const x = btn('btn icon shot-del', '×', `Smazat záběr ${num} (${SHOT_KEYS.del})`);
    x.addEventListener('click', () => this.remove(s.id));
    a.append(up, down, x);
    if (orphan) {
      const sel = h('select', 'bible-input shot-assign');
      sel.setAttribute('aria-label', `Přiřadit záběr ${num} scéně`);
      sel.append(opt('Přiřadit scéně…', ''));
      for (const sc of this.host.scenes()) sel.append(opt(`${sc.label} – ${sc.heading || 'bez záhlaví'}`, sc.id));
      sel.addEventListener('change', () => {
        if (!sel.value) return;
        const to = sel.value;
        this.edit((p) => assignShot(p, s.id, to));
        this.render();
      });
      a.append(sel);
    }
    return a;
  }

  private table(shots: Shot[], nums: Map<string, string>, ro: boolean, orphan: boolean): HTMLElement {
    const table = h('table', 'shots-table');
    const hr = h('tr');
    for (const [t, cls] of [
      ['Záběr', 'c-num'],
      ['Název', 'c-name'],
      ['Velikost', 'c-size'],
      ['Úhel', 'c-angle'],
      ['Pohyb', 'c-move'],
      ['Popis', 'c-desc'],
      ['Obrázek', 'c-img'],
      ['', 'c-act'],
    ])
      hr.append(h('th', cls, t));
    table.createTHead().append(hr);
    const tb = table.createTBody();
    for (const s of shots) {
      const num = nums.get(s.id) ?? '';
      const f = this.fields(s, num, ro);
      const tr = h('tr');
      tr.dataset.shot = s.id;
      const td = (cls: string, ...c: Node[]) => {
        const x = h('td', cls);
        x.append(...c);
        return x;
      };
      tr.append(
        td('c-num', h('strong', 'shot-num', num)),
        td('c-name', f.name),
        td('c-size', f.size),
        td('c-angle', f.angle),
        td('c-move', f.move),
        td('c-desc', f.desc),
        td('c-img', this.image(s, num, ro, false)),
        td('c-act', this.actions(s, num, ro, orphan)),
      );
      tb.append(tr);
    }
    const wrap = h('div', 'shots-table-wrap');
    wrap.append(table);
    return wrap;
  }

  private board(shots: Shot[], nums: Map<string, string>, ro: boolean, orphan: boolean): HTMLElement {
    const grid = h('div', 'shots-board');
    grid.setAttribute('role', 'list');
    for (const s of shots) {
      const num = nums.get(s.id) ?? '';
      const f = this.fields(s, num, ro);
      const card = h('article', 'shot-card');
      card.setAttribute('role', 'listitem');
      card.dataset.shot = s.id;
      card.setAttribute('aria-label', `Záběr ${num}${s.name ? ` – ${s.name}` : ''}`);
      const top = h('div', 'shot-card-top');
      top.append(h('strong', 'shot-num', num), f.name);
      const facts = h('div', 'shot-card-facts');
      facts.append(f.size, f.angle, f.move);
      card.append(this.image(s, num, ro, true), top, facts, f.desc, this.actions(s, num, ro, orphan));
      grid.append(card);
    }
    return grid;
  }

  // ------------------------------------------------------------------ export

  /** The export menu (the bar's „Export“; the same commands are in Soubor ▾ → Exportovat). */
  exportMenu(): MenuItem[] {
    const sc = this.current();
    const one = sc && sc !== ORPHANS ? sc : null;
    const items: MenuItem[] = [
      { label: 'PDF tabulky záběrů…', hint: this.visible && this.mode === 'table' ? SHOT_KEYS.print : undefined, action: () => void this.exportPdf('table') },
      { label: 'Storyboard PDF…', hint: this.visible && this.mode === 'board' ? SHOT_KEYS.print : undefined, action: () => void this.exportPdf('board') },
      { label: 'Tabulka záběrů (.csv)…', action: () => void this.exportCsv() },
    ];
    if (one && this.visible)
      items.push(
        { label: '', separator: true },
        { label: 'PDF tabulky – jen tato scéna…', action: () => void this.exportPdf('table', { sceneId: one }) },
        { label: 'Storyboard PDF – jen tato scéna…', action: () => void this.exportPdf('board', { sceneId: one }) },
      );
    return items;
  }

  private sections(scope: ShotScope) {
    // Exported without conflict markers (D-063).
    const p = withoutMarkers(this.host.project());
    return { p, sections: shotRows(p, this.host.scenes(), scope) };
  }

  /** PDF of the table or the storyboard (default: what is shown); the whole script unless `scope`. */
  async exportPdf(kind: 'table' | 'board' = this.mode, scope: ShotScope = { sceneId: null }) {
    const { p, sections } = this.sections(scope);
    if (!sections.length) return void notify('Žádné záběry k exportu. Přidejte je v pracovišti Záběry (Alt+8).');
    const title = p.meta.title || 'Bez názvu';
    await printPages(kind === 'table' ? shotTableDocs(title, sections) : storyboardDocs(title, sections), {
      paper: p.pageSize === 'letter' ? 'letter' : 'a4',
      orientation: 'portrait',
      footer: `${title} · ${kind === 'table' ? 'Shot list' : 'Storyboard'}`,
      created: new Date(),
    });
  }

  async exportCsv() {
    const { p, sections } = this.sections({ sceneId: null });
    if (!sections.length) return void notify('Žádné záběry k exportu. Přidejte je v pracovišti Záběry (Alt+8).');
    const name = `${(p.meta.title || 'Záběry').replace(/[\\/:*?"<>|]/g, '')} – záběry.csv`;
    try {
      await saveTextFile(name, shotCsv(sections), { name: 'CSV (Excel)', extensions: ['csv'] });
    } catch (e) {
      void notify(`Export se nezdařil.\n${errText(e)}`);
    }
  }
}
