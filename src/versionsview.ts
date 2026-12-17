/**
 * The dialog „Verze projektu“ (#176, D-121): versions kept on this device – saving a named version,
 * importing one from a file, comparing a version with the current script, restoring it as a new unsaved
 * project, downloading, naming and deleting (confirmed, only the row shown).
 */
import { armDownload, type Prepared } from './fileio';
import type { AddResult, ChangeResult, VersionEntry, VersionReason } from './local/versions';
import { cleanShortText, iso } from './shorttext';
import { ELEMENT_LABELS, type Block } from './types';
import { diffVersions, type Change, type VersionDiff } from './versiondiff';

export interface VersionsHost {
  /** The project's key now (`local:…`, `drive:…`, `shared:…`, `mem:…`). */
  proj(): string;
  /** The versions the signed-in account sees (of one project, or all). */
  list(proj?: string): Promise<VersionEntry[]>;
  /** The current script (to compare with). */
  blocks(): Block[];
  /** Keeps the current project as a named version. */
  saveNamed(name: string): Promise<AddResult>;
  /** Picks a project or Fountain file and keeps it as a named version of this project; why not, or null (cancelled: ''). */
  importFile(): Promise<string | null>;
  /** A version's project JSON (null = gone). */
  read(key: string): Promise<string | null>;
  /** Opens a version as a new unsaved project; why not, '' (the user kept the open project), or null (opened). */
  restore(v: VersionEntry, content: string): Promise<string | null>;
  rename(v: VersionEntry, name: string): Promise<ChangeResult>;
  remove(v: VersionEntry): Promise<ChangeResult>;
  /** Shows an element of the current script (the dialog closes). */
  goTo(blockId: string): void;
  prompt(title: string, label: string, value: string): Promise<string | null>;
  confirm(message: string, ok: string): Promise<boolean>;
}

/** Longest version name (graphemes). */
export const NAME_MAX = 80;
/** Changes shown in one comparison (the rest counted). */
export const SHOW_MAX = 400;

const REASON: Record<VersionReason, string> = {
  manual: 'uložená ručně',
  open: 'při otevření',
  hourly: 'během psaní',
  merge: 'před sloučením změn',
  import: 'ze souboru',
};
const KIND: Record<Change['kind'], string> = { add: 'Přidáno', del: 'Smazáno', chg: 'Změněno', move: 'Přesunuto' };

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const button = (text: string, cls = 'btn') => {
  const b = h('button', cls, text);
  b.type = 'button';
  return b;
};

export function versionLabel(v: Pick<VersionEntry, 'name' | 'kind'>): string {
  return v.name || (v.kind === 'auto' ? 'Automatická verze' : 'Verze bez názvu');
}

export function whenLabel(at: number): string {
  const d = new Date(at);
  return `${d.toLocaleDateString('cs-CZ')} ${d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })}`;
}

export function sizeText(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

const CHANGE_MSG: Record<Exclude<ChangeResult, 'done'>, string> = {
  changed: 'Verze se mezitím změnila (třeba v jiném okně) – seznam je obnovený, zkuste to znovu.',
  gone: 'Verze už neexistuje – seznam je obnovený.',
  failed: 'Úložiště v zařízení teď nejde zapsat – nic se nezměnilo.',
};

export function summaryText(d: VersionDiff): string {
  if (d.rough) return `Verze se liší příliš (${d.scenes.length} scén) – níže jsou jen scény, ve kterých je rozdíl.`;
  if (!d.scenes.length) return 'Scénář je stejný jako v této verzi.';
  const parts = [d.changed && `změněno ${d.changed}`, d.added && `přidáno ${d.added}`, d.deleted && `smazáno ${d.deleted}`, d.moved && `přesunuto ${d.moved}`].filter(Boolean);
  return `Od této verze: ${parts.join(', ')} · scén se změnou: ${d.scenes.length}.`;
}

export class VersionsDialog {
  readonly el: HTMLDialogElement;
  private listEl: HTMLUListElement;
  private detail: HTMLElement;
  private status: HTMLElement;
  private scope: HTMLSelectElement;
  private versions: VersionEntry[] = [];
  private selected: string | null = null;

  constructor(private host: VersionsHost) {
    const d = h('dialog', 'versions-dialog');
    d.setAttribute('aria-labelledby', 'ver-title');
    const head = h('div', 'ver-head');
    const title = h('h2', '', 'Verze projektu');
    title.id = 'ver-title';
    const close = button('Zavřít', 'btn ver-close');
    close.addEventListener('click', () => d.close());
    head.append(title, close);

    const tools = h('div', 'ver-tools');
    const save = button('Uložit verzi…', 'btn primary');
    save.addEventListener('click', () => void this.saveNamed());
    const imp = button('Importovat verzi ze souboru…');
    imp.addEventListener('click', () => void this.importFile());
    const scopeLabel = h('label', 'ver-scope');
    scopeLabel.append('Zobrazit ');
    this.scope = h('select');
    for (const [v, t] of [
      ['this', 'Tento projekt'],
      ['all', 'Všechny projekty v zařízení'],
    ]) {
      const o = h('option', '', t);
      o.value = v;
      this.scope.append(o);
    }
    this.scope.addEventListener('change', () => void this.reload());
    scopeLabel.append(this.scope);
    tools.append(save, imp, scopeLabel);

    this.status = h('p', 'ver-status');
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');

    const body = h('div', 'ver-body');
    this.listEl = h('ul', 'ver-list');
    this.listEl.setAttribute('aria-label', 'Uložené verze');
    this.detail = h('section', 'ver-detail');
    this.detail.setAttribute('aria-label', 'Vybraná verze');
    body.append(this.listEl, this.detail);

    const note = h(
      'p',
      'muted small ver-note',
      'Verze jsou uložené jen v tomto zařízení (nesynchronizují se). Automatické verze vznikají při otevření projektu, během psaní a před sloučením změn z jiného zařízení; starší se postupně pročišťují. Pojmenované verze zůstávají, dokud je nesmažete.',
    );
    d.append(head, tools, this.status, body, note);
    this.el = d;
  }

  async open(): Promise<void> {
    if (!this.el.isConnected) document.body.append(this.el);
    this.say('');
    this.selected = null;
    await this.reload();
    if (!this.el.open) this.el.showModal();
  }

  private say(text: string) {
    this.status.textContent = text;
  }

  private async reload(): Promise<void> {
    const all = this.scope.value === 'all';
    this.versions = await this.host.list(all ? undefined : this.host.proj());
    if (this.selected && !this.versions.some((v) => v.key === this.selected)) this.selected = null;
    this.renderList();
    this.renderDetail();
  }

  private renderList() {
    const all = this.scope.value === 'all';
    if (!this.versions.length) {
      this.listEl.replaceChildren(h('li', 'muted ver-empty', all ? 'V tomto zařízení zatím nejsou žádné verze.' : 'Tento projekt zatím nemá žádné verze. Uložte první tlačítkem Uložit verzi…'));
      return;
    }
    this.listEl.replaceChildren(
      ...this.versions.map((v) => {
        const li = h('li');
        const b = button('', 'ver-item');
        b.setAttribute('aria-pressed', String(v.key === this.selected));
        b.dataset.key = v.key;
        const name = h('span', 'ver-name', versionLabel(v));
        if (v.kind === 'named') name.classList.add('named');
        const info = h('span', 'ver-info', `${whenLabel(v.at)} · ${REASON[v.reason] ?? ''}`);
        const stats = h('span', 'ver-info', `${v.pages} str. · ${v.scenes} scén · ${v.words.toLocaleString('cs-CZ')} slov`);
        b.append(name, info, stats);
        if (all) b.append(h('span', 'ver-info ver-proj', iso(v.title || 'Bez názvu')));
        b.addEventListener('click', () => {
          this.selected = v.key;
          this.renderList();
          this.renderDetail();
          this.detail.querySelector<HTMLElement>('h3')?.focus();
        });
        li.append(b);
        return li;
      }),
    );
  }

  private renderDetail() {
    const v = this.versions.find((x) => x.key === this.selected);
    if (!v) {
      this.detail.replaceChildren(h('p', 'muted', this.versions.length ? 'Vyberte verzi v seznamu.' : ''));
      return;
    }
    const title = h('h3', '', versionLabel(v));
    title.tabIndex = -1;
    const meta = h('p', 'ver-meta', `${whenLabel(v.at)} · ${REASON[v.reason] ?? ''} · projekt ${iso(v.title || 'Bez názvu')} · ${sizeText(v.size)}`);
    const acts = h('div', 'ver-actions');
    const compare = button('Porovnat s aktuálním', 'btn primary');
    compare.addEventListener('click', () => void this.compare(v));
    const restore = button('Obnovit jako nový projekt');
    restore.addEventListener('click', () => void this.restore(v));
    const download = button('Stáhnout');
    armDownload(download, () => this.prepareDownload(v), (m) => this.say(m));
    const keep = button(v.kind === 'auto' ? 'Ponechat…' : 'Přejmenovat…');
    keep.title = v.kind === 'auto' ? 'Pojmenovat verzi – pojmenované verze se nemažou automaticky' : 'Změnit název verze';
    keep.addEventListener('click', () => void this.rename(v));
    const del = button('Smazat…', 'btn danger');
    del.addEventListener('click', () => void this.remove(v));
    acts.append(compare, restore, download, keep, del);
    const diff = h('div', 'ver-diff');
    this.detail.replaceChildren(title, meta, acts, diff);
  }

  private async prepareDownload(v: VersionEntry): Promise<Prepared | string> {
    const content = await this.host.read(v.key);
    if (content === null) return 'Verzi se nepodařilo přečíst – možná ji mezitím smazalo jiné okno.';
    const name = cleanShortText(`${v.title || 'Projekt'} – ${versionLabel(v)}`, 120).replace(/[\\/:*?"<>|]/g, '_');
    return { name: `${name}.aidraft.json`, content, filter: { name: 'Projekt AIDraft (.json)', extensions: ['json'] } };
  }

  private async saveNamed() {
    const raw = await this.host.prompt('Uložit verzi', 'Název verze (např. Druhý draft)', '');
    if (raw === null) return;
    const name = cleanShortText(raw, NAME_MAX);
    if (!name) return this.say('Verze potřebuje název.');
    const r = await this.host.saveNamed(name);
    if (r.kind === 'added') {
      this.selected = r.key;
      this.scope.value = 'this';
      await this.reload();
      this.say(`Verze „${name}“ je uložená v tomto zařízení.`);
    } else this.say('Verzi se nepodařilo uložit – úložiště v zařízení je plné nebo nedostupné. Stáhněte si projekt jako soubor.');
  }

  private async importFile() {
    const why = await this.host.importFile();
    if (why === '') return;
    if (why) return this.say(why);
    this.scope.value = 'this';
    await this.reload();
    this.selected = this.versions[0]?.key ?? null;
    this.renderList();
    this.renderDetail();
    this.say('Soubor je uložený jako verze tohoto projektu.');
  }

  private async compare(v: VersionEntry) {
    const content = await this.host.read(v.key);
    const box = this.detail.querySelector('.ver-diff');
    if (!box) return;
    let blocks: Block[];
    try {
      const p = content === null ? null : (JSON.parse(content) as { blocks?: unknown });
      if (!p || !Array.isArray(p.blocks)) throw new Error('bad');
      blocks = (p.blocks as Block[]).filter((b) => b && typeof b.text === 'string' && typeof b.type === 'string');
    } catch {
      return this.say('Verzi se nepodařilo přečíst.');
    }
    const d = diffVersions(blocks, this.host.blocks());
    this.renderDiff(box as HTMLElement, d);
    this.say(summaryText(d));
  }

  private renderDiff(box: HTMLElement, d: VersionDiff) {
    const out: HTMLElement[] = [h('p', 'ver-summary', summaryText(d))];
    let shown = 0;
    for (const s of d.scenes) {
      const sec = h('section', 'ver-scene');
      const head = s.headingId && !s.removed ? button(s.heading || 'Před první scénou', 'ver-scene-head') : h('h4', 'ver-scene-head', s.heading || 'Před první scénou');
      if (s.removed) head.append(h('span', 'ver-tag del', ' (scéna jen ve verzi)'));
      if (head instanceof HTMLButtonElement) {
        head.title = 'Přejít na scénu v editoru';
        head.addEventListener('click', () => {
          this.el.close();
          this.host.goTo(s.headingId!);
        });
      }
      sec.append(head);
      const ul = h('ul', 'ver-changes');
      for (const c of s.changes) {
        if (shown >= SHOW_MAX) break;
        shown++;
        const li = h('li', `ver-change ${c.kind}`);
        li.append(h('span', `ver-tag ${c.kind}`, `${KIND[c.kind]} · ${ELEMENT_LABELS[c.type] ?? c.type}`));
        const text = h('span', 'ver-text');
        if (c.kind === 'chg' && c.words) {
          for (const w of c.words) {
            if (w.k === 'same') text.append(w.t);
            else {
              const m = h(w.k === 'ins' ? 'ins' : 'del', '', w.t);
              text.append(m);
            }
          }
        } else text.textContent = c.text || '(prázdný řádek)';
        li.append(text);
        if (c.id && c.kind !== 'del') {
          const go = button('Ukázat', 'btn ver-go');
          go.setAttribute('aria-label', `Ukázat v editoru: ${(c.text || '').slice(0, 40)}`);
          go.addEventListener('click', () => {
            this.el.close();
            this.host.goTo(c.id!);
          });
          li.append(go);
        }
        ul.append(li);
      }
      sec.append(ul);
      out.push(sec);
      if (shown >= SHOW_MAX) {
        const total = d.added + d.deleted + d.changed + d.moved;
        out.push(h('p', 'muted', `Zobrazeno prvních ${SHOW_MAX} změn z ${total}.`));
        break;
      }
    }
    box.replaceChildren(...out);
  }

  private async restore(v: VersionEntry) {
    const content = await this.host.read(v.key);
    if (content === null) return this.say('Verzi se nepodařilo přečíst – možná ji mezitím smazalo jiné okno.');
    const why = await this.host.restore(v, content);
    if (why === null) this.el.close();
    else if (why) this.say(why);
  }

  private async rename(v: VersionEntry) {
    const raw = await this.host.prompt(v.kind === 'auto' ? 'Ponechat verzi' : 'Přejmenovat verzi', 'Název verze', v.name);
    if (raw === null) return;
    const name = cleanShortText(raw, NAME_MAX);
    if (!name) return this.say('Verze potřebuje název.');
    const r = await this.host.rename(v, name);
    await this.reload();
    this.say(r === 'done' ? `Verze se jmenuje „${name}“ a nebude se mazat automaticky.` : CHANGE_MSG[r]);
  }

  private async remove(v: VersionEntry) {
    if (!(await this.host.confirm(`Smazat verzi ${iso(versionLabel(v))} z ${whenLabel(v.at)}? Tuto akci nejde vrátit.`, 'Smazat'))) return;
    const r = await this.host.remove(v);
    await this.reload();
    this.say(r === 'done' ? 'Verze je smazaná.' : CHANGE_MSG[r]);
  }
}
