/**
 * The Revisions dialog (#345, D-169): Revisions Mode, the list of revisions (name and colour editable), the
 * project's colour list (add, rename, recolour, move, remove, the industry order back) and locked pages.
 * Every change is one step of the script's Zpět / Znovu (the host's `step`).
 */
import type { Project, RevColor, Revision } from './types';
import { REV_COLOR_NAME_MAX, REV_PALETTE_MAX } from './types';
import type { Revisions } from './revisions';
import { holdsHere } from './askdelete';
import { notify } from './fileio';
import { openModal, typingTarget } from './focusreturn';
import { afterClick, leavingField } from './leftbehind';
import { clashed, fieldPlace, followProject, syncActive } from './livefield';
import { holdScroll, redrawKeeping } from './redraw';
import { isDefaultPalette, makeColor, paletteEdits, paletteOf, nextRevision, revisionLook, setPalette, settleColors } from './revpalette';
import { REVISION_COLORS } from './types';
import { formatDate } from './identity';

export interface RevisionsViewHost {
  project(): Project;
  revisions: Revisions;
  /** Runs a change of the revisions as one step of Zpět / Znovu; false = refused (read-only) or nothing changed. */
  step(f: () => void): boolean;
  readOnly(): boolean;
  /** Locks the pages as they are now (one step). */
  lockPages(): void;
  /** Asks, then unlocks the pages (one step). */
  unlockPages(): Promise<void>;
  /** The shown shortcut of „Označit jako revidované“. */
  markKeys: string;
  /** After every change (buttons, status). */
  changed(): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(text: string, cls = 'btn', title?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  return b;
}

export class RevisionsView {
  private dlg: HTMLDialogElement;
  /** A change came while a name was being written: drawn after the field is left (#572). */
  private pending = false;
  /** A button is being pressed: the redraw waits for its click. */
  private pressed = false;
  /** The change being told is made here: the dialog draws itself after it. */
  private own = false;
  /** The colour list as drawn. */
  private drawnPalette = '';

  constructor(private host: RevisionsViewHost) {
    this.dlg = h('dialog', 'rev-dialog');
    this.dlg.setAttribute('aria-label', 'Revize (barevné stránky)');
    this.dlg.addEventListener('click', (e) => e.target === this.dlg && this.dlg.close());
    this.dlg.addEventListener('focusout', () =>
      setTimeout(() => afterClick(() => this.drawPending()), 0),
    );
    this.dlg.addEventListener('pointerdown', () => (this.pressed = true), true);
    for (const up of ['pointerup', 'pointercancel'])
      document.addEventListener(
        up,
        () => {
          if (!this.pressed) return;
          this.pressed = false;
          setTimeout(() => this.drawPending(), 0); // after the click
        },
        true,
      );
    document.body.append(this.dlg);
  }

  get isOpen(): boolean {
    return this.dlg.open;
  }

  /** What waited for a field or a click is drawn. */
  private drawPending() {
    if (this.pending && !this.pressed && this.dlg.open) this.drawAround();
  }

  /**
   * Drawn around what has the focus (#696). A field of the colour list waits while the list is another one: the
   * colours have no ids, the field stands for the one it was drawn for (`placeOf`).
   */
  private drawAround() {
    this.pending = true;
    const a = typingTarget(this.dlg);
    const inside = a instanceof HTMLInputElement && this.dlg.contains(a);
    const other = !!a?.closest('.rev-pal-list') && this.dlg.contains(a) && JSON.stringify(paletteOf(this.rs)) !== this.drawnPalette;
    if (inside && other) return syncActive(this.dlg);
    const was = JSON.parse(this.drawnPalette || '[]') as RevColor[];
    this.render(true);
    if (other) {
      // A button of a colour: the one of the very same colour, wherever it is – never of another at its place.
      const [, kind, i] = /^(p[udx])(\d+)$/.exec((a as HTMLElement).dataset.key ?? '') ?? [];
      const c = was[Number(i)];
      const at = paletteOf(this.rs).flatMap((x, k) => (c && x.name === c.name && x.paper === c.paper ? [k] : []));
      const key = (k: string) => this.dlg.querySelector<HTMLButtonElement>(`[data-key="${k}"]`);
      const to = kind && at.length === 1 ? key(`${kind}${at[0]}`) : null;
      (to && !to.disabled ? to : key('palette'))?.focus({ preventScroll: true });
    }
    // (A colour being picked is left alone: it shows the project's once it is left.)
    if (inside && a.type === 'color' && a.isConnected) this.pending = true;
  }

  /** Redrawn when open (after Zpět / Znovu or a collaborator's change); a name being written is never taken away. */
  refresh() {
    if (!this.dlg.open) return;
    this.pending = true;
    if (this.own) return;
    if (leavingField(this.dlg)) syncActive(this.dlg);
    else afterClick(() => this.drawPending()); // (never under a key held on a button)
  }

  open() {
    this.render();
    if (!this.dlg.open) openModal(this.dlg);
  }

  private change(f: () => void) {
    this.own = true;
    try {
      if (this.host.step(f)) this.host.changed();
    } finally {
      this.own = false;
    }
    this.draw();
  }

  /** Drawn now, or once the focus has arrived where it goes (#636: its field would be replaced under the click). */
  private draw() {
    if (leavingField(this.dlg)) this.pending = true;
    else this.render();
  }

  /** The revisions as the project has them now (#572: a collaborator's edit replaces them while the dialog is open). */
  private get rs() {
    return this.host.project().revisions;
  }

  /** Changes a revision found by its id; deleted meanwhile = nothing (#571: a name being written is dropped). */
  private editRevision(id: string, f: (r: Revision) => void) {
    this.change(() => {
      const x = this.rs.list.find((r) => r.id === id);
      if (!x) return;
      settleColors(this.rs);
      f(x);
    });
  }

  /**
   * Where the colour `c` drawn at place `i` is in the list now (the colours have no ids): the same one wherever it
   * is, else at its place recoloured, or renamed – then only in a list of the `drawn` length: colours just added
   * share one paper, and in place of a deleted one stands its neighbour; -1 = gone.
   */
  private placeOf(c: RevColor, i: number, drawn: number): number {
    const list = paletteOf(this.rs);
    const same = (x: RevColor | undefined) => !!x && x.name === c.name && x.paper === c.paper;
    if (same(list[i])) return i;
    const at = list.findIndex(same);
    if (at >= 0) return at;
    const x = list[i];
    if (!x) return -1;
    const named = list.findIndex((y) => y.name === c.name);
    if (named >= 0) return named;
    const renamed = x.paper === c.paper && list.length === drawn;
    return renamed ? i : -1;
  }

  /**
   * Changes the colour list as the project has it now. `c` = the colour the control was drawn for, `i` its place
   * then: found again wherever it is (the colours have no ids), renamed or recoloured at its place; gone = nothing.
   */
  private editPalette(f: (list: RevColor[], at: number) => RevColor[], c?: RevColor, i = 0, drawn = 0) {
    const at = c ? this.placeOf(c, i, drawn) : i;
    if (at < 0) return this.draw();
    const asDrawn = JSON.stringify(paletteOf(this.rs)) === this.drawnPalette;
    this.change(() => setPalette(this.rs, f(paletteOf(this.rs), at)));
    // (Changed only here, its field being left: the controls stand for the same colours still.)
    if (asDrawn && this.pending) this.drawnPalette = JSON.stringify(paletteOf(this.rs));
    // Not drawn again yet (#636): the control stands for the colour as it is now.
    if (c && this.pending) Object.assign(c, paletteOf(this.rs)[at]);
  }

  private render(around = false) {
    this.pending = false;
    const p = this.host.project();
    const rs = p.revisions;
    const ro = this.host.readOnly();
    const rev = this.host.revisions;
    const cur = rev.currentRevision();
    const next = nextRevision(rs);
    const pal = paletteOf(rs);
    // Keep the focused control's place across the redraw.
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.key;

    const form = h('form');
    form.method = 'dialog';
    form.append(h('h2', '', 'Revize (barevné stránky)'));
    form.append(
      h(
        'p',
        'muted small',
        `Se zapnutým revizním režimem se nově psaný nebo upravený text označí barvou aktuální revize a v okraji dostane hvězdičku. Text označíte i ručně: vyberte ho a dejte Označit jako revidované (${this.host.markKeys}). Pořadí barev: ${pal.map((c) => c.name).join(' → ')}.`,
      ),
    );

    const toggle = h('label', 'rev-toggle');
    const cb = h('input');
    cb.type = 'checkbox';
    cb.dataset.key = 'active';
    cb.checked = rs.active;
    cb.disabled = ro;
    toggle.append(cb, h('span', '', cur ? `Revizní režim – píšete do revize: ${revisionLook(rs, cur).name}` : `Revizní režim (začne revize ${next.name})`));
    cb.addEventListener('change', () => this.change(() => rev.setActive(cb.checked)));
    form.append(toggle);

    // The revisions.
    const list = h('div', 'rev-list');
    list.setAttribute('role', 'list');
    const white = h('div', 'rev-item');
    white.setAttribute('role', 'listitem');
    const wchip = h('span', 'rev-chip');
    wchip.style.background = pal[0].paper;
    white.append(wchip, h('strong', '', pal[0].name), h('span', 'muted small', 'původní verze'));
    list.append(white);
    const counts = new Map<string, number>();
    // A working note is no part of the script (#341, D-165): its marks aren't counted.
    const notes = new Set(this.host.project().blocks.filter((b) => b.type === 'note').map((b) => b.id));
    for (const [id, br] of Object.entries(rs.marks)) if (!notes.has(id)) for (const [, , r] of br.m) counts.set(r, (counts.get(r) ?? 0) + 1);
    rs.list.forEach((r) => {
      const look = revisionLook(rs, r);
      const row = h('div', 'rev-item' + (r.id === rs.current ? ' current' : ''));
      row.setAttribute('role', 'listitem');
      const color = h('input', 'rev-color');
      color.type = 'color';
      color.value = look.color.paper;
      color.disabled = ro;
      color.dataset.key = `rc-${r.id}`;
      color.title = `Barva revize ${look.name}`;
      color.setAttribute('aria-label', color.title);
      color.style.borderColor = look.color.mark;
      let shown = look.color.paper;
      color.addEventListener('change', () => {
        const [was, own] = [this.rs.list.find((x) => x.id === r.id), color.value];
        const theirs = was ? revisionLook(this.rs, was).color.paper : shown;
        this.editRevision(r.id, (x) => {
          x.color = { ...makeColor(x.color?.name ?? look.color.name, own), name: x.color?.name ?? look.color.name };
        });
        if (theirs !== shown) clashed({ kept: own, other: theirs }); // written over a collaborator's (#688)
        shown = own;
      });
      const name = h('input', 'rev-name');
      name.value = look.name;
      name.maxLength = REV_COLOR_NAME_MAX;
      name.disabled = ro;
      name.dataset.key = `rn-${r.id}`;
      name.setAttribute('aria-label', 'Název revize');
      name.addEventListener('change', () =>
        this.editRevision(r.id, (x) => {
          const v = name.value.trim();
          if (v) x.name = v;
        }),
      );
      followProject(fieldPlace(name, 'f', 'rev', `list[${r.id}].name`), () => {
        const x = this.rs.list.find((y) => y.id === r.id);
        return x && revisionLook(this.rs, x).name;
      });
      const state = r.locked ? 'uzamčená' : r.id === rs.current ? (rs.active ? 'právě se píše' : 'otevřená (režim vypnutý)') : '';
      row.append(color, name, h('span', 'muted small', [formatDate(r.date), `${counts.get(r.id) ?? 0} úprav`, state].filter(Boolean).join(' · ')));
      list.append(row);
    });
    form.append(list);

    const actions = h('div', 'dlg-actions');
    const lock = btn(cur ? `Zamknout „${revisionLook(rs, cur).name}“ a začít „${next.name}“` : `Začít revizi „${next.name}“`);
    lock.disabled = ro;
    lock.dataset.key = 'lock';
    lock.addEventListener('click', () => this.change(() => (rev.currentRevision() ? rev.lockAndNext() : rev.setActive(true))));
    const clear = btn('Vymazat revize', 'btn danger');
    clear.disabled = ro || !rs.list.length;
    clear.dataset.key = 'clear';
    clear.addEventListener('click', async () => {
      const here = holdsHere(notify, () => this.host.readOnly());
      if ((await rev.confirmClear()) && here()) this.change(() => rev.clearAll());
    });
    actions.append(clear, h('span', 'spacer'), lock);
    form.append(actions);

    // The colour list.
    const palBox = h('details', 'rev-palette');
    palBox.open = palBox.open || !!this.dlg.querySelector('.rev-palette[open]');
    const sum = h('summary', '', `Pořadí barev (${pal.length})`);
    sum.dataset.key = 'palette';
    palBox.append(sum);
    palBox.append(h('p', 'muted small', 'Barvy dalších revizí v tomto pořadí; první je původní verze. Už začaté revize si barvu nechají.'));
    const plist = h('ol', 'rev-pal-list');
    plist.dataset.fresh = ''; // (its buttons are for the colour they were drawn with)
    pal.forEach((x, i) => {
      const c = { ...x };
      const li = h('li', 'rev-pal-item');
      const col = h('input', 'rev-color');
      col.type = 'color';
      col.value = c.paper;
      col.disabled = ro;
      col.dataset.key = `pc${i}`;
      col.title = `Barva ${c.name}`;
      col.setAttribute('aria-label', col.title);
      col.addEventListener('change', () => {
        const [own, shown] = [col.value, c.paper];
        const theirs = paletteOf(this.rs)[this.placeOf(c, i, pal.length)]?.paper;
        this.editPalette((l, k) => paletteEdits.update(l, k, makeColor(l[k].name, own)), c, i, pal.length);
        if (theirs !== undefined && theirs !== shown) clashed({ kept: own, other: theirs }); // (as a revision's)
      });
      const nm = h('input', 'rev-name');
      nm.value = c.name;
      nm.maxLength = REV_COLOR_NAME_MAX;
      nm.disabled = ro;
      nm.dataset.key = `pn${i}`;
      nm.setAttribute('aria-label', `Název ${i + 1}. barvy`);
      nm.addEventListener('change', () => {
        const v = nm.value.trim();
        const now = paletteOf(this.rs)[this.placeOf(c, i, pal.length)]?.name ?? c.name;
        if (v && v !== now) this.editPalette((l, k) => paletteEdits.update(l, k, { ...l[k], name: makeColor(v, l[k].paper).name }), c, i, pal.length);
        else nm.value = now;
      });
      followProject(nm, () => paletteOf(this.rs)[this.placeOf(c, i, pal.length)]?.name);
      const up = btn('↑', 'btn small', `Posunout ${c.name} výš`);
      up.disabled = ro || i === 0;
      up.dataset.key = `pu${i}`;
      up.addEventListener('click', () => this.editPalette((l, k) => paletteEdits.move(l, k, -1), c, i, pal.length));
      const down = btn('↓', 'btn small', `Posunout ${c.name} níž`);
      down.disabled = ro || i === pal.length - 1;
      down.dataset.key = `pd${i}`;
      down.addEventListener('click', () => this.editPalette((l, k) => paletteEdits.move(l, k, 1), c, i, pal.length));
      const del = btn('×', 'btn small', `Odebrat ${c.name}`);
      del.disabled = ro || pal.length <= 2;
      del.dataset.key = `px${i}`;
      del.addEventListener('click', () => this.editPalette((l, k) => paletteEdits.remove(l, k), c, i, pal.length));
      li.append(col, nm, up, down, del);
      plist.append(li);
    });
    palBox.append(plist);
    const palActions = h('div', 'dlg-actions');
    const add = btn('+ Přidat barvu');
    add.disabled = ro || pal.length >= REV_PALETTE_MAX;
    add.dataset.key = 'padd';
    add.addEventListener('click', () => this.editPalette((l) => paletteEdits.add(l, makeColor(`Barva ${l.length + 1}`, '#e0e0e0'))));
    const reset = btn('Obnovit průmyslové pořadí');
    reset.disabled = ro || isDefaultPalette(pal);
    reset.dataset.key = 'reset';
    reset.title = REVISION_COLORS.map((c) => c.name).join(' → ');
    reset.addEventListener('click', () => this.editPalette(() => REVISION_COLORS.map((c) => ({ ...c }))));
    palActions.append(add, h('span', 'spacer'), reset);
    palBox.append(palActions);
    form.append(palBox);

    // Locked pages.
    const pages = h('div', 'rev-pages');
    const locked = !!p.pageLock;
    pages.append(h('h3', '', 'Zamčené strany'));
    pages.append(
      h(
        'p',
        'muted small',
        locked
          ? `Strany jsou zamčené (${p.pageLock!.pages.length}). Čísla stran zůstávají; co přibude, přeteče na strany 12A, 12B …, vypuštěná strana se spojí s předchozí („11–12“).`
          : 'Zamčením se současné strany zafixují – pro rozdané stránky v produkci. Čísla scén se zamykají zvlášť (zámek v liště).',
      ),
    );
    const lp = btn(locked ? 'Odemknout strany…' : 'Zamknout strany');
    lp.disabled = ro;
    lp.dataset.key = 'pages';
    lp.addEventListener('click', async () => {
      if (this.host.project().pageLock) await this.host.unlockPages();
      else this.host.lockPages();
      this.host.changed();
      this.render();
    });
    pages.append(lp);
    form.append(pages);

    const end = h('div', 'dlg-actions');
    const close = h('button', 'btn primary', 'Hotovo');
    close.value = 'close';
    close.dataset.key = 'close';
    end.append(h('span', 'spacer'), close);
    form.append(end);
    if (around) {
      const fresh = h('div');
      fresh.append(form);
      const back = holdScroll(this.dlg, '', '.rev-item');
      if (redrawKeeping(this.dlg, fresh, () => this.dlg.querySelector<HTMLElement>('[data-key="close"]')?.focus())) {
        back();
        this.drawnPalette = JSON.stringify(pal);
      } else this.pending = true;
      return;
    }
    this.dlg.replaceChildren(form);
    this.drawnPalette = JSON.stringify(pal);
    if (focusKey) this.dlg.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus();
  }
}
