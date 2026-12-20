/**
 * Scene Breakdown – side panel for the scene with the caret: characters, locations and props
 * assigned to the scene, suggestions detected in the script (character cues, heading location),
 * and quick add (existing entity, or a new one created in the Bible on the fly).
 */
import { BibleEntity, BibleKind, BIBLE_KINDS, Project } from './types';
import { scenePlotLine, type SceneInfo } from './scenes';
import { BIBLE_LABELS, detectInScene, findByName, isLinked, link, linkAllDetected, newEntity, titleCase, unlink } from './bible';
import { avatar } from './bibleview';
import { notify } from './fileio';
import { stripInvisible } from './shorttext';
import { reveal } from './navigate';

export interface BreakdownHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** Index of the scene with the caret (-1 = none). */
  currentScene(): number;
  change(): void;
  openInBible(entityId: string): void;
  showPanel(open: boolean): void;
  readOnly(): boolean;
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

export class SceneBreakdown {
  isOpen = false;
  private lastKey = '';

  constructor(
    private panel: HTMLElement,
    private host: BreakdownHost,
  ) {}

  open(v: boolean) {
    this.isOpen = v;
    this.host.showPanel(v);
    this.lastKey = '';
    if (v) this.render();
  }

  toggle() {
    this.open(!this.isOpen);
  }

  /** Called on caret moves and data changes; re-renders only when something relevant changed. */
  refresh(force = false) {
    if (!this.isOpen) return;
    if (this.panel.contains(document.activeElement) && !force) return; // don't disturb typing in the panel
    const scene = this.host.scenes()[this.host.currentScene()];
    const b = this.host.project().bible;
    const key = scene
      ? JSON.stringify([scene.id, scene.heading, scene.characters, scene.color, this.host.project().plotLines.find((l) => l.id === scene.color) ?? null, b.links.filter((l) => l.sceneId === scene.id).map((l) => l.entityId), b.entities.map((e) => [e.id, e.name, e.aliases, e.images[0]?.length ?? 0]), sceneDays(this.host.project(), scene.id).map((d) => [d.id, d.n, d.date]), sceneShotCount(this.host.project(), scene.id)])
      : 'none';
    if (!force && key === this.lastKey) return;
    this.lastKey = key;
    this.render();
  }

  private render() {
    const p = this.panel;
    const scene = this.host.scenes()[this.host.currentScene()];
    const head = h('div', 'sn-head');
    head.append(h('strong', '', 'Rozpis scény'), h('span', 'spacer'));
    const close = btn('btn icon panel-close', '×', 'Zavřít panel (Esc)');
    close.addEventListener('click', () => this.open(false));
    head.append(close);
    if (!scene) {
      p.replaceChildren(head, h('p', 'sn-empty', 'Klikněte do scény ve scénáři – tady se zobrazí její postavy, lokace a rekvizity.'));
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
    const body = h('div', 'bd-body');
    const days = sceneDays(this.host.project(), scene.id);
    if (days.length) body.append(this.daysRow(scene.label, days));
    if (this.host.openShots) body.append(this.shotsRow(scene.id, scene.label));
    for (const kind of BIBLE_KINDS) body.append(this.section(scene, kind));

    if (!this.host.readOnly()) {
      const all = btn('btn', 'Propojit vše detekované v celém scénáři');
      all.title = 'Vytvoří chybějící postavy a lokace v Bibli a přiřadí je ke všem scénám, kde se vyskytují';
      all.addEventListener('click', () => {
        const r = linkAllDetected(this.host.project().bible, this.host.scenes());
        this.host.change();
        this.refresh(true);
        void notify(`Přidáno do Bible: ${r.created}, nových přiřazení ke scénám: ${r.linked}.`);
      });
      body.append(all);
    }
    p.replaceChildren(head, title, body);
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

  private section(scene: SceneInfo, kind: BibleKind): HTMLElement {
    const bible = this.host.project().bible;
    const ro = this.host.readOnly();
    const sec = h('section', 'bd-section');
    sec.append(h('h3', '', BIBLE_LABELS[kind].plural));

    // Assigned
    const linked = bible.links
      .filter((l) => l.sceneId === scene.id)
      .map((l) => bible.entities.find((e) => e.id === l.entityId))
      .filter((e): e is BibleEntity => !!e && e.kind === kind);
    const chips = h('div', 'bd-chips');
    for (const e of linked) {
      const c = h('span', 'bd-chip');
      const open = btn('bd-chip-open', '');
      open.append(avatar(e, 'bible-avatar small'), document.createTextNode(e.name || 'Bez jména'));
      open.title = 'Otevřít v Bibli';
      open.addEventListener('click', () => this.host.openInBible(e.id));
      c.append(open);
      if (!ro) {
        const x = btn('bd-chip-x', '×', `Odebrat ${e.name} ze scény`);
        x.addEventListener('click', () => {
          unlink(bible, scene.id, e.id);
          this.host.change();
          this.refresh(true);
        });
        c.append(x);
      }
      chips.append(c);
    }
    if (!linked.length) chips.append(h('span', 'muted small', 'Nic přiřazeno.'));
    sec.append(chips);

    // Detected in the script, not assigned yet
    if (kind !== 'prop' && !ro) {
      const d = detectInScene(scene, bible, kind);
      const sugg: HTMLElement[] = [];
      for (const e of d.matched) {
        if (isLinked(bible, scene.id, e.id)) continue;
        const s = btn('bible-chip add', `+ ${e.name}`, `Přiřadit ${e.name} ke scéně`);
        s.addEventListener('click', () => {
          link(bible, scene.id, e.id);
          this.host.change();
          this.refresh(true);
        });
        sugg.push(s);
      }
      for (const n of d.unknown) {
        const s = btn('bible-chip add new', `+ ${n} (nová v Bibli)`, `Vytvořit ${n} v Bibli a přiřadit ke scéně`);
        s.addEventListener('click', () => {
          const e = newEntity(kind, titleCase(n), { aliases: [n] });
          bible.entities.push(e);
          link(bible, scene.id, e.id);
          this.host.change();
          this.refresh(true);
        });
        sugg.push(s);
      }
      if (sugg.length) {
        const box = h('div', 'bd-suggest');
        box.append(h('span', 'muted small', 'Ve scénáři:'), ...sugg);
        sec.append(box);
      }
    }

    // Quick add (existing or new)
    if (!ro) {
      const form = h('form', 'bd-add');
      const input = h('input', 'bible-input');
      input.placeholder = kind === 'prop' ? 'Přidat rekvizitu…' : kind === 'character' ? 'Přidat postavu…' : 'Přidat lokaci…';
      const dl = h('datalist');
      dl.id = `bd-${kind}`;
      for (const e of bible.entities.filter((x) => x.kind === kind && !isLinked(bible, scene.id, x.id))) dl.append(new Option(e.name));
      input.setAttribute('list', dl.id);
      const add = btn('btn', 'Přidat');
      add.type = 'submit';
      form.append(input, dl, add);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = stripInvisible(input.value).trim(); // D-120
        if (!name) return;
        let e = findByName(bible, kind, name);
        if (!e) {
          e = newEntity(kind, name);
          bible.entities.push(e);
        }
        link(bible, scene.id, e.id);
        this.host.change();
        this.refresh(true);
        // Keep typing: focus the same field again after the re-render.
        requestAnimationFrame(() => this.panel.querySelector<HTMLInputElement>(`input[list="bd-${kind}"]`)?.focus());
      });
      sec.append(form);
    }
    return sec;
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
