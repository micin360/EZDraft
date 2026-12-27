/**
 * The dialog „Verze projektu“ (#176, D-121): versions kept on this device – saving a named version,
 * importing one from a file, comparing a version with the current script, restoring it as a new unsaved
 * project, downloading, naming and deleting (confirmed, only the row shown). For a project on the
 * account's own Drive also its versions there (#184, D-125): one list with where each version is,
 * versions only on Drive (read checked, never saved on the device), why one stays on the device,
 * sending it again, deleting the copy on Drive too (to its trash) and the room the versions take.
 */
import { announce } from './announce';
import type { DriveListing, DriveVersionItem, DriveVersionRead } from './cloud/driveversions';
import { holdsHere } from './askdelete';
import { armDownload, type Prepared } from './fileio';
import { openModal } from './focusreturn';
import type { AddResult, ChangeResult, DriveCopy, DriveWhy, ReadResult, VersionEntry, VersionReason } from './local/versions';
import { cleanShortText, clipGraphemes, iso } from './shorttext';
import { ELEMENT_LABELS, normalizeProject, type Block } from './types';
import { diffVersions, wordDiff, type Change, type VersionDiff } from './versiondiff';
import { plural, pluralForm } from './workspacestatus';
import type { TextMark } from './textmarks';

export interface VersionsHost {
  /** The project's key now (`local:…`, `drive:…`, `shared:…`, `mem:…`). */
  proj(): string;
  /** The versions the signed-in account sees (of one project, or all). */
  list(proj?: string): Promise<VersionEntry[]>;
  /** The current script (to compare with). */
  blocks(): Block[];
  /** Its text formatting (#353); absent = formatting is not compared. */
  textMarks?(): TextMark[];
  /** Keeps the current project as a named version. */
  saveNamed(name: string): Promise<AddResult>;
  /** Picks a project or Fountain file and keeps it as a named version of this project; why not, or null (cancelled: ''). */
  importFile(): Promise<string | null>;
  /** A version's project JSON and its missing images, or why there is none. */
  read(key: string): Promise<ReadResult | 'gone' | 'damaged'>;
  /** Opens a version as a new unsaved project; why not, '' (the user kept the open project), or null (opened). */
  restore(v: Pick<VersionEntry, 'title' | 'at'>, content: string): Promise<string | null>;
  rename(v: VersionEntry, name: string): Promise<ChangeResult>;
  /** Deletes a version on the device; `drive` given = its copy on Drive to the trash first (stops when that fails: why). */
  remove(v: VersionEntry, drive?: DriveVersionItem): Promise<ChangeResult | string>;
  /** The project's name now (the file name of a version only on Drive). */
  title(): string;
  /** The project is on the signed-in account's own Drive: its versions there are shown. */
  driveApplies(proj: string): boolean;
  /** The project's copies on Drive (version key → copy). */
  copies(proj: string): Promise<Map<string, DriveCopy>>;
  /** The project's versions on Drive, or why they could not be read now. */
  driveList(proj: string): Promise<DriveListing | string>;
  /** A version only on Drive, read (checked); or why not. */
  readDrive(item: DriveVersionItem): Promise<DriveVersionRead | string>;
  /** Moves a version file to the Drive trash: null = done, else why not. */
  trashDrive(item: DriveVersionItem): Promise<string | null>;
  /** Asks again for a version kept on the device only to go to Drive; `gone` = sent, but its file is not on Drive any more. */
  retry(v: VersionEntry, gone: boolean): Promise<boolean>;
  online(): boolean;
  /** A build without the cloud (#668): nothing is said about versions on Drive. */
  noCloud?: boolean;
  /** Shows an element of the current script (the dialog closes). */
  goTo(blockId: string): void;
  /** `ok` = the confirm button's word for this action (Uložit, Přejmenovat, Ponechat). */
  prompt(title: string, label: string, value: string, ok: string): Promise<string | null>;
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

/** The room the project's versions may take on Drive (shown; the limit itself is the delivery's). */
export const DRIVE_ROOM_BYTES = 200 * 1024 * 1024;
/** From this share of the room on, a warning. */
export const DRIVE_ROOM_WARN = 0.9;

/** Why a version stays on the device only (said in the detail). */
export const WHY: Record<DriveWhy, string> = {
  size: 'Verze je větší než 200 MB – na Google Disk se neukládá.',
  limit: 'Verze tohoto projektu na Google Disku zabírají celých 200 MB. Uvolněte místo smazáním starších verzí na Disku.',
  full: 'Google Disk je plný, nebo by na něm nezbylo místo pro samotné projekty.',
  'missing-image': 'Některé obrázky verze už v zařízení nejsou – neúplná kopie se na Disk neukládá.',
  damaged: 'Verzi nejde přečíst – na Google Disk se neukládá.',
  'not-own': 'Projekt nepatří vašemu účtu Google – jeho verze zůstávají v zařízení.',
  off: 'Ukládání verzí na Google Disk je vypnuté (Nastavení).',
  denied: 'Google Disk uložení odmítl.',
  upload: 'Nahrávání na Google Disk se nepodařilo zahájit.',
  'drive-gone': 'Kopie na Google Disku už není (je v koši nebo smazaná).',
};

/** Where a version is (the list's label and its class). */
export type Source = 'local' | 'both' | 'drive' | 'wait' | 'warn';
export const SOURCE_LABEL: Record<Source, string> = {
  local: 'Jen v zařízení',
  both: 'Zařízení i Disk',
  drive: 'Jen na Disku',
  wait: 'Čeká na odeslání',
  warn: 'Jen v zařízení!',
};

/** A row of the list: a version on the device (with its copy and its file on Drive), or one only on Drive. */
type Row = { dev: VersionEntry; copy?: DriveCopy; file?: DriveVersionItem } | { dev?: undefined; file: DriveVersionItem };
/** A version of the device that couldn't be read. */
const NOT_READ = {
  gone: 'Verzi se nepodařilo přečíst – možná ji mezitím smazalo jiné okno.',
  damaged: 'Verze je v zařízení poškozená nebo neúplná, a tak ji nejde přečíst. Zkuste jinou verzi nebo zálohu.',
};
const rowKey = (r: Row) => (r.dev ? r.dev.key : `drv:${r.file.fileId}`);
const rowAt = (r: Row) => (r.dev ? r.dev.at : r.file.at);

/** What the list shows of Drive: nothing (not a Drive project of the account), loading, why not, or the listing. */
type DriveView = { s: 'none' } | { s: 'loading' } | { s: 'error'; why: string } | { s: 'ok'; listing: DriveListing };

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

/** „12 str. · 1 scéna · 2 slova“ (#485). */
export const statsText = (s: { pages: number; scenes: number; words: number }) =>
  `${s.pages} str. · ${plural(s.scenes, 'scéna', 'scény', 'scén')} · ${s.words.toLocaleString('cs-CZ')} ${pluralForm(s.words, 'slovo', 'slova', 'slov')}`;

/** Images of a version no longer on the device: „1 obrázek této verze už v zařízení není“ … (#485). */
export const missingImagesText = (n: number) => `${plural(n, 'obrázek', 'obrázky', 'obrázků')} této verze už v zařízení ${n >= 2 && n <= 4 ? 'nejsou' : 'není'}`;

/** A version is a project of its own: never bound to the sharing it came from (as when restored). */
export function withoutShare(content: string): string {
  try {
    const p = JSON.parse(content) as Record<string, unknown>;
    if (p && typeof p === 'object' && !Array.isArray(p) && 'share' in p) {
      delete p.share;
      return JSON.stringify(p);
    }
  } catch {
    /* downloaded as it is */
  }
  return content;
}

export class VersionsDialog {
  readonly el: HTMLDialogElement;
  private listEl: HTMLUListElement;
  private detail: HTMLElement;
  private status: HTMLElement;
  private scope: HTMLSelectElement;
  private versions: VersionEntry[] = [];
  private rows: Row[] = [];
  private copies = new Map<string, DriveCopy>();
  private drive: DriveView = { s: 'none' };
  /** Each reload's number: an answer of an earlier one (another account, another project) is never shown. */
  private loads = 0;
  private quota: HTMLElement;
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

    const body = h('div', 'ver-body');
    this.listEl = h('ul', 'ver-list');
    this.listEl.setAttribute('aria-label', 'Uložené verze');
    this.detail = h('section', 'ver-detail');
    this.detail.setAttribute('aria-label', 'Vybraná verze');
    body.append(this.listEl, this.detail);

    this.quota = h('div', 'ver-quota');
    this.quota.hidden = true;
    const note = h(
      'p',
      'muted small ver-note',
      `Verze jsou uložené v tomto zařízení.${this.host.noCloud ? '' : ' U projektů na vašem Google Disku se pojmenované verze a jedna automatická denně ukládají i na Disk (složka „AIDraft – verze projektů“).'} Automatické verze vznikají při otevření projektu, během psaní a před sloučením změn z jiného zařízení; starší se postupně pročišťují. Pojmenované verze zůstávají, dokud je nesmažete.`,
    );
    d.append(head, tools, this.status, body, this.quota, note);
    this.el = d;
  }

  async open(): Promise<void> {
    if (!this.el.isConnected) document.body.append(this.el);
    this.say('');
    this.selected = null;
    await this.reload();
    if (!this.el.open) openModal(this.el);
  }

  private say(text: string) {
    this.status.textContent = text;
    announce(text);
  }

  private async reload(fresh = false): Promise<void> {
    const load = ++this.loads;
    const all = this.scope.value === 'all';
    const proj = this.host.proj();
    const versions = await this.host.list(all ? undefined : proj);
    const drive = !all && this.host.driveApplies(proj);
    const copies = drive ? await this.host.copies(proj).catch(() => new Map<string, DriveCopy>()) : new Map<string, DriveCopy>();
    if (load !== this.loads) return;
    this.versions = versions;
    this.copies = copies;
    // The listing shown before stays while it loads again (no flicker); none for another scope.
    if (!drive) this.drive = { s: 'none' };
    else if (this.drive.s !== 'ok' || fresh) this.drive = { s: 'loading' };
    this.show();
    // Drive's listing comes when it comes (the device's versions are usable meanwhile).
    if (drive) void this.loadDrive(load, proj);
  }

  private async loadDrive(load: number, proj: string): Promise<void> {
    let listing: DriveListing | string;
    try {
      listing = await this.host.driveList(proj);
    } catch {
      listing = 'Verze na Google Disku se teď nepodařilo načíst.';
    }
    // A later reload (another account signed in, another scope) owns the dialog now.
    if (load !== this.loads) return;
    this.drive = typeof listing === 'string' ? { s: 'error', why: listing } : { s: 'ok', listing };
    this.show();
  }

  /** The rows from what is loaded: the device's versions (with their copy and file) and the ones only on Drive. */
  private show() {
    const files = this.drive.s === 'ok' ? this.drive.listing.files : [];
    const byId = new Map(files.map((f) => [f.fileId, f]));
    const byVid = new Map(files.map((f) => [f.vid, f]));
    const used = new Set<string>();
    const rows: Row[] = this.versions.map((v) => {
      const copy = this.copies.get(v.key);
      // Its file: the one its copy row names, or (sent by another window) the one with its version ID.
      const file = (copy?.fileId ? byId.get(copy.fileId) : undefined) ?? (copy ? byVid.get(v.key.slice(v.key.lastIndexOf(':') + 1)) : undefined);
      if (file) used.add(file.fileId);
      return { dev: v, copy, file };
    });
    for (const f of files) if (!used.has(f.fileId)) rows.push({ file: f });
    this.rows = rows.sort((a, b) => rowAt(b) - rowAt(a));
    if (this.selected && !this.rows.some((r) => rowKey(r) === this.selected)) this.selected = null;
    this.renderList();
    this.renderDetail();
    this.renderQuota();
  }

  /** Where a row's version is; null = not said (not a Drive project of the account). */
  private source(r: Row): Source | null {
    if (!r.dev) return 'drive';
    if (this.drive.s === 'none') return null;
    if (r.file) return 'both';
    const c = r.copy;
    if (c?.state === 'pending') return 'wait';
    // Sent, but not on Drive any more (the listing says so): on the device only.
    if (c?.state === 'sent' && this.drive.s !== 'ok') return 'both';
    if (c && r.dev.kind === 'named') return 'warn';
    return 'local';
  }

  /** Sent, but its file is not on Drive any more (the listing says so). */
  private goneFromDrive(r: Row): boolean {
    return !!r.dev && !r.file && r.copy?.state === 'sent' && this.drive.s === 'ok';
  }

  /** Why a row's version is on the device only (its copy's reason, or a sent one gone from Drive). */
  private why(r: Row): string {
    if (!r.dev || r.file) return '';
    const c = r.copy;
    if (this.goneFromDrive(r)) return WHY['drive-gone'];
    if (c && (c.state === 'local' || c.state === 'limit' || c.state === 'full')) return (c.why ? WHY[c.why] : c.state === 'local' ? '' : WHY[c.state]) || 'Verze zůstala jen v zařízení.';
    return '';
  }

  private renderQuota() {
    const d = this.drive;
    this.quota.hidden = d.s === 'none';
    if (d.s === 'none') return this.quota.replaceChildren();
    if (d.s === 'loading') return this.quota.replaceChildren(h('p', 'ver-load', 'Načítám verze z Google Disku…'));
    if (d.s === 'error') {
      const why = `${d.why} V seznamu jsou jen verze v tomto zařízení.`;
      if (this.quota.textContent !== why) announce(why);
      return this.quota.replaceChildren(h('p', 'ver-load', why));
    }
    const used = d.listing.used;
    const share = Math.min(1, used / DRIVE_ROOM_BYTES);
    const bar = h('div', 'ver-bar');
    bar.setAttribute('aria-hidden', 'true');
    const fill = h('span');
    fill.style.width = `${Math.round(share * 100)}%`;
    bar.append(fill);
    const out: HTMLElement[] = [h('p', 'ver-line', `Verze na Disku: ${used ? sizeText(used) : '0 MB'} z 200 MB`), bar];
    if (share >= DRIVE_ROOM_WARN) {
      bar.classList.add('warn');
      out.push(h('p', 'ver-warn', 'Místo pro verze na Disku dochází. Starší automatické verze se přesouvají do koše; pojmenované zůstávají – nepotřebné smažte.'));
    }
    out.push(h('p', 'muted small ver-trash', 'Verze přesunuté do koše na Google Disku zabírají místo ještě 30 dní, dokud se koš nevysype.'));
    this.quota.replaceChildren(...out);
  }

  private renderList() {
    const all = this.scope.value === 'all';
    if (!this.rows.length) {
      this.listEl.replaceChildren(h('li', 'muted ver-empty', all ? 'V tomto zařízení zatím nejsou žádné verze.' : 'Tento projekt zatím nemá žádné verze. Uložte první tlačítkem Uložit verzi…'));
      return;
    }
    this.listEl.replaceChildren(
      ...this.rows.map((r) => {
        const key = rowKey(r);
        const li = h('li');
        const b = button('', 'ver-item');
        b.setAttribute('aria-pressed', String(key === this.selected));
        b.dataset.key = key;
        const v = r.dev;
        const kind = v ? v.kind : r.file!.kind;
        const name = h('span', 'ver-name', versionLabel({ name: v ? v.name : r.file!.name, kind }));
        if (kind === 'named') name.classList.add('named');
        b.append(name);
        if (v) {
          b.append(h('span', 'ver-info', `${whenLabel(v.at)} · ${REASON[v.reason] ?? ''}`), h('span', 'ver-info', statsText(v)));
          if (all) b.append(h('span', 'ver-info ver-proj', iso(v.title || 'Bez názvu')));
        } else {
          const f = r.file!;
          b.append(h('span', 'ver-info', `${whenLabel(f.at)} · na Google Disku`));
          if (f.stats) b.append(h('span', 'ver-info', statsText(f.stats)));
        }
        const src = this.source(r);
        if (src) b.append(h('span', `ver-src ver-src-${src}`, SOURCE_LABEL[src]));
        b.addEventListener('click', () => {
          this.selected = key;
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
    const r = this.rows.find((x) => rowKey(x) === this.selected);
    if (!r) {
      this.detail.replaceChildren(h('p', 'muted', this.rows.length ? 'Vyberte verzi v seznamu.' : ''));
      return;
    }
    if (!r.dev) return this.renderDriveDetail(r.file);
    const v = r.dev;
    const title = h('h3', '', versionLabel(v));
    title.tabIndex = -1;
    const meta = h('p', 'ver-meta', `${whenLabel(v.at)} · ${REASON[v.reason] ?? ''} · projekt ${iso(v.title || 'Bez názvu')} · ${sizeText(v.size)}`);
    const where: HTMLElement[] = [];
    const src = this.source(r);
    if (src) {
      const p = h('p', `ver-source ver-source-${src}`);
      p.append(h('b', '', `${SOURCE_LABEL[src]}${SOURCE_LABEL[src].endsWith('!') ? '' : '.'} `), this.why(r) || (src === 'wait' ? 'Odešle se na Google Disk, až to půjde.' : src === 'both' ? 'Kopie je uložená na Google Disku.' : ''));
      const c = r.copy;
      const gone = this.goneFromDrive(r);
      if (gone || (c && (c.state === 'local' || c.state === 'limit' || c.state === 'full') && c.why !== 'off' && c.why !== 'not-own' && c.why !== 'size')) {
        const again = button('Zkusit znovu odeslat');
        again.addEventListener('click', () => void this.retry(v, again, gone));
        p.append(' ', again);
      }
      where.push(p);
    }
    const acts = h('div', 'ver-actions');
    const compare = button('Porovnat s aktuálním', 'btn primary');
    compare.addEventListener('click', () => void this.compare(v, compare));
    const restore = button('Obnovit jako nový projekt');
    restore.addEventListener('click', () => void this.restore(v, restore));
    const download = button('Stáhnout');
    armDownload(download, () => this.prepareDownload(v), (m) => this.say(m));
    const keep = button(v.kind === 'auto' ? 'Ponechat…' : 'Přejmenovat…');
    keep.title = v.kind === 'auto' ? 'Pojmenovat verzi – pojmenované verze se nemažou automaticky' : 'Změnit název verze';
    keep.addEventListener('click', () => void this.rename(v));
    const del = button('Smazat…', 'btn danger');
    del.addEventListener('click', () => void this.remove(v));
    acts.append(compare, restore, download, keep, del);
    const diff = h('div', 'ver-diff');
    this.detail.replaceChildren(title, meta, ...where, acts, diff);
  }

  /** A version only on Drive: read from there when used (checked), never saved on the device (6A). */
  private renderDriveDetail(f: DriveVersionItem) {
    const title = h('h3', '', versionLabel(f));
    title.tabIndex = -1;
    const meta = h('p', 'ver-meta', `${whenLabel(f.at)} · na Google Disku · ${sizeText(f.size)}${f.stats ? ` · ${statsText(f.stats)}` : ''}`);
    const where = h('p', 'ver-source ver-source-drive');
    where.append(
      h('b', '', `${SOURCE_LABEL.drive}. `),
      f.inFolder ? 'V tomto zařízení není – při použití se stáhne z Disku (do zařízení se neukládá).' : 'Soubor je mimo složku verzí – jen ke čtení.',
    );
    const acts = h('div', 'ver-actions');
    const compare = button('Porovnat s aktuálním', 'btn primary');
    compare.addEventListener('click', () => void this.compareDrive(f, compare));
    const restore = button('Obnovit jako nový projekt');
    restore.addEventListener('click', () => void this.restoreDrive(f, restore));
    const download = button('Stáhnout');
    armDownload(download, () => this.prepareDriveDownload(f), (m) => this.say(m));
    acts.append(compare, restore, download);
    if (f.inFolder) {
      const trash = button('Přesunout do koše…', 'btn danger');
      trash.addEventListener('click', () => void this.trashDrive(f));
      acts.append(trash);
    }
    this.detail.replaceChildren(title, meta, where, acts, h('div', 'ver-diff'));
  }

  /**
   * A version read from Drive and checked: its project's text, or null when it may not be used (said;
   * a file that is not what was sent is offered only as it is, 5A).
   */
  private async driveText(f: DriveVersionItem): Promise<string | null> {
    if (!this.host.online()) {
      this.say('Verze je jen na Google Disku – připojte se k internetu.');
      return null;
    }
    let r: DriveVersionRead | string;
    try {
      r = await this.host.readDrive(f);
    } catch {
      r = 'Verzi se nepodařilo stáhnout z Google Disku – zkuste to znovu.';
    }
    if (typeof r === 'string') {
      this.say(r);
      return null;
    }
    if (!r.verified) {
      this.offerAsIs(f, r.text);
      return null;
    }
    return r.text;
  }

  /** The file on Drive is not what was sent (changed or damaged there): only "as it is", with a warning. */
  private offerAsIs(f: DriveVersionItem, text: string) {
    if (rowKey({ file: f }) !== this.selected) return;
    this.detail.querySelector('.ver-asis')?.remove();
    const box = h('div', 'ver-asis ver-warn');
    const why = h('p', '', 'Soubor na Google Disku se liší od verze, která se tam uložila (byl změněn nebo poškozen). Aplikace ho neotevře ani neporovná; můžete si ho stáhnout tak, jak je.');
    why.id = 'ver-asis-why';
    box.append(why);
    const asIs = button('Stáhnout tak, jak je');
    asIs.setAttribute('aria-describedby', why.id); // the focus comes to it: the whole reason is read
    armDownload(
      asIs,
      async () => ({ name: `${cleanShortText(`${this.host.title() || 'Projekt'} – ${versionLabel(f)} (neověřeno)`, 120)}.json`, content: text, filter: { name: 'Soubor JSON', extensions: ['json'] } }),
      (m) => this.say(m),
    );
    box.append(asIs);
    this.detail.querySelector('.ver-actions')?.after(box);
    this.say('Soubor na Google Disku se liší od uložené verze.');
    asIs.focus();
  }

  private async compareDrive(f: DriveVersionItem, btn: HTMLButtonElement) {
    const box = this.detail.querySelector<HTMLElement>('.ver-diff');
    if (!box) return;
    btn.disabled = true;
    try {
      const text = await this.driveText(f);
      if (text === null || !box.isConnected || this.selected !== rowKey({ file: f })) return;
      let blocks: Block[];
      let marks: TextMark[] | undefined;
      try {
        ({ blocks, textMarks: marks } = normalizeProject(JSON.parse(text)));
      } catch {
        return this.say('Verzi z Google Disku se nepodařilo přečíst jako projekt.');
      }
      const d = this.diff(blocks, marks);
      this.renderDiff(box, d);
      this.say(summaryText(d));
    } finally {
      btn.disabled = false;
    }
  }

  private async restoreDrive(f: DriveVersionItem, btn: HTMLButtonElement) {
    if (btn.disabled) return;
    btn.disabled = true;
    const here = holdsHere((t) => this.say(t));
    try {
      const text = await this.driveText(f);
      if (text === null || !here()) return;
      const why = await this.host.restore({ title: this.host.title(), at: f.at }, text);
      if (why === null) this.el.close();
      else if (why) this.say(why);
    } finally {
      btn.disabled = false;
    }
  }

  private async prepareDriveDownload(f: DriveVersionItem): Promise<Prepared | string> {
    const text = await this.driveText(f);
    if (text === null) return this.status.textContent || 'Verzi se nepodařilo připravit ke stažení.';
    return { name: `${cleanShortText(`${this.host.title() || 'Projekt'} – ${versionLabel(f)}`, 120)}.aidraft.json`, content: withoutShare(text), filter: { name: 'Projekt AIDraft (.json)', extensions: ['json'] } };
  }

  private async trashDrive(f: DriveVersionItem) {
    if (!this.host.online()) return this.say('Přesunout verzi do koše na Google Disku jde jen s připojením k internetu.');
    const here = holdsHere((t) => this.say(t)); // (which folder on Drive: the open project's)
    if (!(await this.host.confirm(`Přesunout verzi ${iso(versionLabel(f))} z ${whenLabel(f.at)} do koše na Google Disku? V koši zůstane 30 dní, pak ji Disk smaže.`, 'Přesunout do koše')) || !here()) return;
    let why: string | null;
    try {
      why = await this.host.trashDrive(f);
    } catch {
      why = 'Verzi se nepodařilo přesunout do koše – zkuste to znovu.';
    }
    if (why) return this.say(why);
    await this.reload(true);
    this.say('Verze je v koši na Google Disku.');
    this.focusSelected();
  }

  private async retry(v: VersionEntry, btn: HTMLButtonElement, gone: boolean) {
    btn.disabled = true;
    const ok = await this.host.retry(v, gone).catch(() => false);
    await this.reload();
    this.say(ok ? 'Verze se znovu odešle na Google Disk.' : 'Verzi teď nejde znovu odeslat.');
    this.focusSelected();
  }

  private async prepareDownload(v: VersionEntry): Promise<Prepared | string> {
    const r = await this.host.read(v.key);
    if (typeof r === 'string') return NOT_READ[r];
    const content = withoutShare(r.content);
    if (r.missing) this.say(`Pozor: ${missingImagesText(r.missing)} – soubor je bez nich.`);
    // The file name is made safe by the download itself (safeFileName).
    return { name: `${cleanShortText(`${v.title || 'Projekt'} – ${versionLabel(v)}`, 120)}.aidraft.json`, content, filter: { name: 'Projekt AIDraft (.json)', extensions: ['json'] } };
  }

  private async saveNamed() {
    const here = holdsHere((t) => this.say(t));
    const raw = await this.host.prompt('Uložit verzi', 'Název verze (např. Druhý draft)', '', 'Uložit');
    if (raw === null) return;
    const name = cleanShortText(raw, NAME_MAX);
    if (!name) return this.say('Verze potřebuje název.');
    if (!here()) return;
    const r = await this.host.saveNamed(name);
    if (r.kind === 'added') {
      this.selected = r.key;
      this.scope.value = 'this';
      await this.reload();
      this.say(`Verze „${iso(name)}“ je uložená v tomto zařízení.`);
      this.focusSelected();
    } else if (r.kind === 'account') this.say('Projekt patří účtu, který tu teď není přihlášený – přihlaste se jím, pak verzi uložíte.');
    else this.say('Verzi se nepodařilo uložit – úložiště v zařízení je plné nebo nedostupné. Stáhněte si projekt jako soubor.');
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

  private async compare(v: VersionEntry, btn: HTMLButtonElement) {
    const box = this.detail.querySelector<HTMLElement>('.ver-diff');
    if (!box) return;
    btn.disabled = true;
    try {
      const r = await this.host.read(v.key);
      // Another version was chosen meanwhile: its detail is shown, this result is not.
      if (!box.isConnected || this.selected !== v.key) return;
      if (typeof r === 'string') return this.say(NOT_READ[r]);
      let blocks: Block[];
      let marks: TextMark[] | undefined;
      try {
        ({ blocks, textMarks: marks } = normalizeProject(JSON.parse(r.content)));
      } catch {
        return this.say('Verzi se nepodařilo přečíst jako projekt.');
      }
      const d = this.diff(blocks, marks);
      this.renderDiff(box, d);
      this.say(summaryText(d));
    } finally {
      btn.disabled = false;
    }
  }

  /** A version compared with the current script – with its formatting when the host gives it (#353). */
  private diff(blocks: Block[], marks: TextMark[] | undefined): VersionDiff {
    const now = this.host.textMarks?.();
    return diffVersions(blocks, this.host.blocks(), undefined, now ? { older: marks, newer: now } : undefined);
  }

  private renderDiff(box: HTMLElement, d: VersionDiff) {
    const out: HTMLElement[] = [h('p', 'ver-summary', summaryText(d))];
    let shown = 0;
    for (const s of d.scenes) {
      const sec = h('section', 'ver-scene');
      const head = s.headingId && !s.removed ? button(s.heading || 'Před první scénou', 'ver-scene-head') : h('h4', 'ver-scene-head', s.heading || 'Před první scénou');
      if (s.removed) head.append(h('span', 'ver-tag del', ' (scéna jen ve verzi)'));
      if (s.removed && head instanceof HTMLHeadingElement) head.prepend(h('span', 'ver-sr', 'Smazaná scéna: '));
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
        if (c.kind === 'chg' && c.old !== undefined) {
          // Word parts only for what is shown (computed here, not for the whole comparison).
          for (const w of wordDiff(c.old, c.text)) {
            if (w.k === 'same') text.append(w.t);
            else {
              const m = h(w.k === 'ins' ? 'ins' : 'del');
              m.append(h('span', 'ver-sr', w.k === 'ins' ? ' [přidáno: ' : ' [smazáno: '), w.t, h('span', 'ver-sr', '] '));
              text.append(m);
            }
          }
        } else text.textContent = c.text || '(prázdný řádek)';
        if (c.dual !== undefined) text.append(h('span', 'ver-dual', c.dual ? ' · dvojitý dialog' : ' · už ne dvojitý dialog'));
        if (c.fmt) text.append(h('span', 'ver-dual', ' · změněné formátování'));
        li.append(text);
        if (c.id && c.kind !== 'del') {
          const go = button('Ukázat', 'btn ver-go');
          go.setAttribute('aria-label', `Ukázat v editoru: ${clipGraphemes(c.text || '', 40)}`);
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
      const total = d.added + d.deleted + d.changed + d.moved;
      if (shown >= SHOW_MAX && total > shown) {
        out.push(h('p', 'muted', `Zobrazeno prvních ${SHOW_MAX} změn z ${total}.`));
        break;
      }
    }
    box.replaceChildren(...out);
  }

  private async restore(v: VersionEntry, btn: HTMLButtonElement) {
    if (btn.disabled) return;
    btn.disabled = true;
    const here = holdsHere((t) => this.say(t));
    try {
      const r = await this.host.read(v.key);
      if (typeof r === 'string') return this.say(NOT_READ[r]);
      if (r.missing && !(await this.host.confirm(`Verzi ${iso(versionLabel(v))} chybí ${plural(r.missing, 'obrázek', 'obrázky', 'obrázků')} (v zařízení už nejsou). Obnovit ji i tak bez nich?`, 'Obnovit bez obrázků'))) return;
      if (!here()) return;
      const why = await this.host.restore(v, r.content);
      if (why === null) this.el.close();
      else if (why) this.say(why);
    } finally {
      btn.disabled = false;
    }
  }

  private async rename(v: VersionEntry) {
    const raw = await this.host.prompt(v.kind === 'auto' ? 'Ponechat verzi' : 'Přejmenovat verzi', 'Název verze', v.name, v.kind === 'auto' ? 'Ponechat' : 'Přejmenovat');
    if (raw === null) return;
    const name = cleanShortText(raw, NAME_MAX);
    if (!name) return this.say('Verze potřebuje název.');
    const r = await this.host.rename(v, name);
    await this.reload();
    this.say(r === 'done' ? `Verze se jmenuje „${iso(name)}“ a nebude se mazat automaticky.` : CHANGE_MSG[r]);
    this.focusSelected();
  }

  private async remove(v: VersionEntry) {
    const row = this.rows.find((r) => r.dev?.key === v.key);
    const file = row?.file;
    const question = `Smazat verzi ${iso(versionLabel(v))} z ${whenLabel(v.at)}? Tuto akci nejde vrátit.`;
    let alsoDrive: DriveVersionItem | undefined;
    if (file) {
      // A copy on Drive: where to delete (3A: on the device only unless chosen; Drive only online).
      const where = await this.chooseDelete(question, file.inFolder);
      if (!where) return;
      if (where === 'both') alsoDrive = file;
    } else {
      const sent = row?.dev && row.copy?.state === 'sent' ? '\n\nJejí kopie na Google Disku (složka „AIDraft – verze projektů“) zůstane.' : '';
      if (!(await this.host.confirm(`${question}${sent}`, 'Smazat'))) return;
    }
    let r: ChangeResult | string;
    try {
      r = await this.host.remove(v, alsoDrive);
    } catch {
      r = 'failed';
    }
    await this.reload(!!alsoDrive);
    if (r === 'done') this.say(alsoDrive ? 'Verze je smazaná v zařízení a její kopie je v koši na Google Disku.' : 'Verze je smazaná v tomto zařízení.');
    else this.say(r in CHANGE_MSG ? CHANGE_MSG[r as Exclude<ChangeResult, 'done'>] : r);
    this.focusSelected();
  }

  /** The delete dialog of a version with a copy on Drive: on the device only (preselected), or the copy too. */
  private chooseDelete(question: string, inFolder: boolean): Promise<'device' | 'both' | null> {
    const online = this.host.online();
    const d = h('dialog', 'ver-choose');
    d.setAttribute('aria-labelledby', 'ver-choose-q');
    const q = h('p', '', question);
    q.id = 'ver-choose-q';
    const set = h('fieldset', 'ver-choices');
    set.append(h('legend', 'ver-sr', 'Co smazat'));
    const radio = (value: 'device' | 'both', label: string, hint: string, checked: boolean, disabled: boolean) => {
      const l = h('label', 'ver-choice');
      const i = h('input');
      i.type = 'radio';
      i.name = 'ver-del';
      i.value = value;
      i.checked = checked;
      i.disabled = disabled;
      const t = h('span');
      t.append(h('b', '', label), h('br'), h('span', 'muted small', hint));
      l.append(i, t);
      return l;
    };
    const driveHint = !inFolder
      ? 'Soubor na Disku je mimo složku verzí – aplikace ho nemění.'
      : online
        ? 'Kopie se přesune do koše na Google Disku (30 dní ji tam jde obnovit).'
        : 'Jen s připojením k internetu.';
    set.append(radio('device', 'Jen v zařízení', 'Kopie na Google Disku zůstane.', true, false), radio('both', 'I kopii na Google Disku', driveHint, false, !online || !inFolder));
    const btns = h('div', 'ver-choose-actions');
    const cancel = button('Zrušit');
    const ok = button('Smazat', 'btn danger');
    btns.append(cancel, ok);
    d.append(q, set, btns);
    this.el.append(d);
    return new Promise((resolve) => {
      let out: 'device' | 'both' | null = null;
      cancel.addEventListener('click', () => d.close());
      ok.addEventListener('click', () => {
        const v = d.querySelector<HTMLInputElement>('input[name="ver-del"]:checked')?.value;
        out = v === 'both' || v === 'device' ? v : null;
        d.close();
      });
      d.addEventListener('close', () => {
        d.remove();
        resolve(out);
      });
      openModal(d);
      cancel.focus();
    });
  }

  /** After the list was rebuilt: the focus on the chosen version (or the first one, or the list). */
  private focusSelected() {
    const items = [...this.listEl.querySelectorAll<HTMLButtonElement>('.ver-item')];
    const el = items.find((b) => b.dataset.key === this.selected) ?? items[0];
    if (el) el.focus();
    else {
      this.listEl.tabIndex = -1;
      this.listEl.focus();
    }
  }

  /** The signed-in account changed: what is shown is reloaded (another account's versions are not). */
  refresh(): void {
    if (this.el.open) void this.reload();
  }
}
