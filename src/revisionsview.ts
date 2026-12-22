/**
 * The Revisions dialog (#345, D-169): Revisions Mode, the list of revisions (name and colour editable), the
 * project's colour list (add, rename, recolour, move, remove, the industry order back) and locked pages.
 * Every change is one step of the script's Zpět / Znovu (the host's `step`).
 */
import type { Project } from './types';
import { REV_COLOR_NAME_MAX, REV_PALETTE_MAX } from './types';
import type { Revisions } from './revisions';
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

  constructor(private host: RevisionsViewHost) {
    this.dlg = h('dialog', 'rev-dialog');
    this.dlg.addEventListener('click', (e) => e.target === this.dlg && this.dlg.close());
    document.body.append(this.dlg);
  }

  get isOpen(): boolean {
    return this.dlg.open;
  }

  /** Redrawn when open (after Zpět / Znovu or a collaborator's change). */
  refresh() {
    if (this.dlg.open) this.render();
  }

  open() {
    this.render();
    if (!this.dlg.open) this.dlg.showModal();
  }

  private change(f: () => void) {
    if (this.host.step(f)) this.host.changed();
    this.render();
  }

  private render() {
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
    rs.list.forEach((r, i) => {
      const look = revisionLook(rs, r);
      const row = h('div', 'rev-item' + (r.id === rs.current ? ' current' : ''));
      row.setAttribute('role', 'listitem');
      const color = h('input', 'rev-color');
      color.type = 'color';
      color.value = look.color.paper;
      color.disabled = ro;
      color.dataset.key = `rc${i}`;
      color.title = `Barva revize ${look.name}`;
      color.setAttribute('aria-label', color.title);
      color.style.borderColor = look.color.mark;
      color.addEventListener('change', () =>
        this.change(() => {
          settleColors(rs);
          const x = rs.list[i];
          if (x) x.color = { ...makeColor(x.color?.name ?? look.color.name, color.value), name: x.color?.name ?? look.color.name };
        }),
      );
      const name = h('input', 'rev-name');
      name.value = look.name;
      name.maxLength = REV_COLOR_NAME_MAX;
      name.disabled = ro;
      name.dataset.key = `rn${i}`;
      name.setAttribute('aria-label', 'Název revize');
      name.addEventListener('change', () =>
        this.change(() => {
          settleColors(rs);
          const x = rs.list[i];
          const v = name.value.trim();
          if (x && v) x.name = v;
        }),
      );
      const state = r.locked ? 'uzamčená' : r.id === rs.current ? (rs.active ? 'právě se píše' : 'otevřená (režim vypnutý)') : '';
      row.append(color, name, h('span', 'muted small', [formatDate(r.date), `${counts.get(r.id) ?? 0} úprav`, state].filter(Boolean).join(' · ')));
      list.append(row);
    });
    form.append(list);

    const actions = h('div', 'dlg-actions');
    const lock = btn(cur ? `Zamknout „${revisionLook(rs, cur).name}“ a začít „${next.name}“` : `Začít revizi „${next.name}“`);
    lock.disabled = ro;
    lock.dataset.key = 'lock';
    lock.addEventListener('click', () => this.change(() => (cur ? rev.lockAndNext() : rev.setActive(true))));
    const clear = btn('Vymazat revize', 'btn danger');
    clear.disabled = ro || !rs.list.length;
    clear.addEventListener('click', async () => {
      if (await rev.confirmClear()) this.change(() => rev.clearAll());
    });
    actions.append(clear, h('span', 'spacer'), lock);
    form.append(actions);

    // The colour list.
    const palBox = h('details', 'rev-palette');
    palBox.open = palBox.open || !!this.dlg.querySelector('.rev-palette[open]');
    palBox.append(h('summary', '', `Pořadí barev (${pal.length})`));
    palBox.append(h('p', 'muted small', 'Barvy dalších revizí v tomto pořadí; první je původní verze. Už začaté revize si barvu nechají.'));
    const plist = h('ol', 'rev-pal-list');
    const setList = (next: typeof pal) => this.change(() => setPalette(rs, next));
    pal.forEach((c, i) => {
      const li = h('li', 'rev-pal-item');
      const col = h('input', 'rev-color');
      col.type = 'color';
      col.value = c.paper;
      col.disabled = ro;
      col.dataset.key = `pc${i}`;
      col.title = `Barva ${c.name}`;
      col.setAttribute('aria-label', col.title);
      col.addEventListener('change', () => setList(paletteEdits.update(pal, i, makeColor(c.name, col.value))));
      const nm = h('input', 'rev-name');
      nm.value = c.name;
      nm.maxLength = REV_COLOR_NAME_MAX;
      nm.disabled = ro;
      nm.dataset.key = `pn${i}`;
      nm.setAttribute('aria-label', `Název ${i + 1}. barvy`);
      nm.addEventListener('change', () => {
        const v = nm.value.trim();
        if (v && v !== c.name) setList(paletteEdits.update(pal, i, { ...c, name: makeColor(v, c.paper).name }));
        else nm.value = c.name;
      });
      const up = btn('↑', 'btn small', `Posunout ${c.name} výš`);
      up.disabled = ro || i === 0;
      up.dataset.key = `pu${i}`;
      up.addEventListener('click', () => setList(paletteEdits.move(pal, i, -1)));
      const down = btn('↓', 'btn small', `Posunout ${c.name} níž`);
      down.disabled = ro || i === pal.length - 1;
      down.dataset.key = `pd${i}`;
      down.addEventListener('click', () => setList(paletteEdits.move(pal, i, 1)));
      const del = btn('×', 'btn small', `Odebrat ${c.name}`);
      del.disabled = ro || pal.length <= 2;
      del.dataset.key = `px${i}`;
      del.addEventListener('click', () => setList(paletteEdits.remove(pal, i)));
      li.append(col, nm, up, down, del);
      plist.append(li);
    });
    palBox.append(plist);
    const palActions = h('div', 'dlg-actions');
    const add = btn('+ Přidat barvu');
    add.disabled = ro || pal.length >= REV_PALETTE_MAX;
    add.dataset.key = 'padd';
    add.addEventListener('click', () => setList(paletteEdits.add(pal, makeColor(`Barva ${pal.length + 1}`, '#e0e0e0'))));
    const reset = btn('Obnovit průmyslové pořadí');
    reset.disabled = ro || isDefaultPalette(pal);
    reset.title = REVISION_COLORS.map((c) => c.name).join(' → ');
    reset.addEventListener('click', () => setList(REVISION_COLORS.map((c) => ({ ...c }))));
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
      if (locked) await this.host.unlockPages();
      else this.host.lockPages();
      this.host.changed();
      this.render();
    });
    pages.append(lp);
    form.append(pages);

    const end = h('div', 'dlg-actions');
    const close = h('button', 'btn primary', 'Hotovo');
    close.value = 'close';
    end.append(h('span', 'spacer'), close);
    form.append(end);
    this.dlg.replaceChildren(form);
    if (focusKey) this.dlg.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus();
  }
}
