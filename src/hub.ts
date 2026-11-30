/**
 * Projects Hub – the start page: continue the last project, create a new one from a template
 * (in the computer or on Google Drive), open projects from Documents/AIDraft, Google Drive,
 * projects shared with me and other recent files.
 */
import type { CloudController } from './cloud/controller';
import { DriveFile, fileTitle, listDriveProjects } from './cloud/drive';
import type { CloudProjectInfo } from './cloud/firestore';
import { DriveAuthError } from './cloud/auth';
import type { LocalProject, ProjectStore } from './store';
import { RecentFile, TemplateId, TEMPLATES } from './templates';
import { showContextMenu } from './contextmenu';
import { formatDate } from './identity';

export interface HubHost {
  cloud: CloudController;
  store: ProjectStore;
  current(): { name: string; where: string } | null;
  continueCurrent(): void;
  /** The device's settings (D-067). */
  openSettings(): void;
  newProject(template: TemplateId, title: string, where: 'local' | 'drive'): Promise<void>;
  openFile(): Promise<void>;
  openLocal(p: LocalProject): Promise<void>;
  openDrive(f: DriveFile): Promise<void>;
  openShared(pid: string): Promise<void>;
  trashDrive(f: DriveFile): Promise<boolean>;
  openRecent(r: RecentFile): Promise<void>;
  recent(): RecentFile[];
  forgetRecent(path: string): void;
  isDesktop(): boolean;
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

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class ProjectsHub {
  private root: HTMLElement;
  private body: HTMLElement;
  private query = '';
  private local: LocalProject[] = [];
  private drive: DriveFile[] | null = null;
  private shared: CloudProjectInfo[] = [];
  private driveError: string | null = null;
  private loading = false;
  private template: TemplateId = 'film';
  private target: 'local' | 'drive' = 'local';
  visible = false;

  constructor(private host: HubHost) {
    this.root = h('section', 'hub');
    this.root.id = 'hub';
    this.root.hidden = true;
    this.root.setAttribute('aria-label', 'Projekty');
    this.body = h('div', 'hub-inner');
    this.root.append(this.body);
    document.body.append(this.root);
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.host.current()) {
        e.preventDefault();
        this.host.continueCurrent();
      }
    });
    host.cloud.subscribe(() => {
      if (this.visible) void this.reload();
    });
  }

  show() {
    this.visible = true;
    this.root.hidden = false;
    document.body.classList.add('hub-open');
    this.render();
    void this.reload();
    requestAnimationFrame(() => this.root.querySelector<HTMLElement>('.hub-primary')?.focus());
  }

  hide() {
    this.visible = false;
    this.root.hidden = true;
    document.body.classList.remove('hub-open');
  }

  private async reload() {
    const c = this.host.cloud;
    this.loading = true;
    this.render();
    const [local, drive, shared] = await Promise.all([
      this.host.store.listLocal().catch(() => [] as LocalProject[]),
      c.hasDrive
        ? listDriveProjects().catch((e) => {
            this.driveError = e instanceof DriveAuthError ? 'drive-auth' : errMsg(e);
            return null;
          })
        : Promise.resolve(null),
      c.listShared().catch(() => [] as CloudProjectInfo[]),
    ]);
    if (drive) this.driveError = null;
    this.local = local;
    this.drive = drive;
    this.shared = shared;
    this.loading = false;
    if (this.visible) this.render();
  }

  // ------------------------------------------------------------------ rendering

  private render() {
    const c = this.host.cloud;
    const parts: HTMLElement[] = [];

    const head = h('header', 'hub-head');
    const brand = h('div', 'hub-brand');
    brand.append(h('strong', '', 'AIDraft'), h('span', 'muted', 'Projekty'));
    const acct = h('div', 'hub-account');
    const gear = btn('btn icon', '⚙');
    gear.setAttribute('aria-label', 'Nastavení');
    gear.title = 'Nastavení (Ctrl+,)';
    gear.addEventListener('click', () => this.host.openSettings());
    acct.append(gear);
    if (c.configured && !c.user) {
      const s = btn('btn', 'Přihlásit se přes Google');
      s.title = 'Pro ukládání na Google Disk a sdílení s kolegy';
      s.addEventListener('click', () => void c.signInInteractive());
      acct.append(s);
    } else if (c.user) {
      if (c.user.photo) {
        const img = h('img', 'account-photo');
        img.src = c.user.photo;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        acct.append(img);
      }
      acct.append(h('span', '', c.user.name));
      if (!c.hasDrive) {
        const s = btn('btn', 'Povolit Google Disk');
        s.addEventListener('click', () => void c.signInInteractive());
        acct.append(s);
      }
    }
    head.append(brand, acct);
    parts.push(head);

    const top = h('div', 'hub-top');
    const cur = this.host.current();
    if (cur) {
      const card = h('div', 'hub-card hub-continue');
      card.append(h('span', 'hub-kicker', 'Pokračovat'), h('strong', 'hub-title', cur.name), h('span', 'muted small hub-path', cur.where));
      const go = btn('btn primary hub-primary', 'Pokračovat v psaní');
      go.addEventListener('click', () => this.host.continueCurrent());
      card.append(go);
      top.append(card);
    }

    const create = h('form', 'hub-card hub-new');
    create.append(h('span', 'hub-kicker', 'Nový projekt'));
    const title = h('input', 'hub-input');
    title.placeholder = 'Název projektu';
    title.setAttribute('aria-label', 'Název nového projektu');
    create.append(title);
    const tpl = h('div', 'hub-templates');
    for (const t of TEMPLATES) {
      const b = btn('hub-template', '');
      b.setAttribute('aria-pressed', String(this.template === t.id));
      b.append(h('strong', '', t.name), h('span', 'muted small', t.description));
      b.addEventListener('click', () => {
        this.template = t.id;
        for (const x of Array.from(tpl.children)) x.setAttribute('aria-pressed', String(x === b));
      });
      tpl.append(b);
    }
    create.append(tpl);
    const row = h('div', 'hub-row');
    const where = h('div', 'hub-seg');
    const options: ['local' | 'drive', string, boolean][] = [
      ['local', '💻 V počítači', this.host.isDesktop()],
      ['drive', '☁ Na Google Disku', c.hasDrive],
    ];
    if (!options.find(([v, , ok]) => v === this.target && ok)) this.target = this.host.isDesktop() ? 'local' : c.hasDrive ? 'drive' : 'local';
    for (const [v, label, ok] of options) {
      const b = btn('hub-seg-btn', label);
      b.disabled = !ok;
      b.setAttribute('aria-pressed', String(this.target === v));
      b.title = v === 'local' ? 'Dokumenty › AIDraft › <název projektu>' : 'Google Disk › AIDraft › <název projektu>';
      b.addEventListener('click', () => {
        this.target = v;
        for (const x of Array.from(where.children)) x.setAttribute('aria-pressed', String(x === b));
      });
      where.append(b);
    }
    const make = btn('btn primary', 'Vytvořit');
    make.type = 'submit';
    if (!cur) make.classList.add('hub-primary');
    row.append(where, make);
    create.append(row);
    create.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.host.newProject(this.template, title.value, this.target);
    });
    top.append(create);
    parts.push(top);

    const tools = h('div', 'hub-tools');
    const search = h('input', 'hub-input hub-search');
    search.type = 'search';
    search.placeholder = 'Hledat projekty…';
    search.value = this.query;
    search.setAttribute('aria-label', 'Hledat projekty');
    search.addEventListener('input', () => {
      this.query = search.value;
      this.renderLists();
    });
    const open = btn('btn', 'Otevřít soubor…');
    open.addEventListener('click', () => void this.host.openFile());
    tools.append(search, open);
    parts.push(tools);

    const lists = h('div', 'hub-lists');
    parts.push(lists);
    this.body.replaceChildren(...parts);
    this.renderLists();
  }

  private matches(s: string): boolean {
    const q = this.query.trim().toLocaleLowerCase('cs');
    return !q || s.toLocaleLowerCase('cs').includes(q);
  }

  private section(title: string, cards: HTMLElement[], empty?: string): HTMLElement {
    const sec = h('section', 'hub-section');
    sec.append(h('h2', '', title));
    if (!cards.length && empty) sec.append(h('p', 'muted', empty));
    if (cards.length) {
      const grid = h('div', 'hub-grid');
      grid.append(...cards);
      sec.append(grid);
    }
    return sec;
  }

  private renderLists() {
    const lists = this.body.querySelector<HTMLElement>('.hub-lists');
    if (!lists) return;
    const c = this.host.cloud;
    const store = this.host.store;
    const out: HTMLElement[] = [];

    // In the computer
    if (this.host.isDesktop()) {
      const cards = this.local
        .filter((p) => this.matches(p.name))
        .map((p) => {
          const isOpen = store.loc.kind === 'local' && store.loc.dir === p.dir;
          return this.card(p.name, `${formatDate(new Date(p.modified).toISOString())}${isOpen ? ' · otevřený' : ''}`, () =>
            isOpen ? this.host.continueCurrent() : void this.host.openLocal(p),
          );
        });
      out.push(this.section('V počítači (Dokumenty › AIDraft)', cards, this.loading ? 'Načítám…' : this.query ? 'Nic nenalezeno.' : 'Zatím žádné projekty.'));
    }

    // Google Drive
    if (c.configured) {
      let empty = '';
      let cards: HTMLElement[] = [];
      if (!c.user) empty = 'Po přihlášení účtem Google sem můžete projekty ukládat (Soubor → Uložit jako → Uložit na Google Disk).';
      else if (!c.hasDrive || this.driveError === 'drive-auth') empty = 'Povolte přístup ke Google Disku (tlačítko nahoře).';
      else if (this.driveError) empty = `Seznam se nepodařilo načíst: ${this.driveError}`;
      else if (!this.drive) empty = 'Načítám…';
      else {
        cards = this.drive.filter((f) => this.matches(fileTitle(f.name))).map((f) => this.driveCard(f));
        if (!cards.length) empty = this.query ? 'Nic nenalezeno.' : 'Zatím žádné projekty na Disku.';
      }
      out.push(this.section('Na Google Disku', cards, empty));
    }

    // Shared with me
    const shared = this.shared.filter((p) => this.matches(p.title));
    if (shared.length) {
      out.push(
        this.section(
          'Sdíleno se mnou',
          shared.map((p) => {
            const card = this.card(
              p.title,
              `sdílí ${p.ownerName || 'kolega'} · ${p.link === 'view' ? 'jen čtení' : p.link === 'edit' ? 'úpravy' : 'sdílení vypnuto'}`,
              p.link === 'off' ? null : () => void this.host.openShared(p.id),
            );
            card.classList.add('shared');
            return card;
          }),
        ),
      );
    }

    // Other recent files (outside Documents/AIDraft)
    if (this.host.isDesktop()) {
      const known = new Set(this.local.map((p) => p.dir));
      const recent = this.host.recent().filter((r) => this.matches(r.name) && ![...known].some((d) => r.path.startsWith(d)));
      if (recent.length) {
        out.push(
          this.section(
            'Další nedávné soubory',
            recent.map((r) => {
              const card = this.card(r.name, r.path, () => void this.host.openRecent(r));
              card.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showContextMenu(e.clientX, e.clientY, [
                  { label: 'Otevřít', action: () => void this.host.openRecent(r) },
                  {
                    label: 'Odebrat ze seznamu',
                    action: () => {
                      this.host.forgetRecent(r.path);
                      this.renderLists();
                    },
                  },
                ]);
              });
              return card;
            }),
          ),
        );
      }
    }

    lists.replaceChildren(...out);
  }

  private card(title: string, meta: string, open: (() => void) | null): HTMLElement {
    const card = h('article', 'hub-card hub-project');
    const main = btn('hub-open', '');
    main.append(h('strong', 'hub-title', title || 'Bez názvu'), h('span', 'muted small hub-path', meta));
    if (open) main.addEventListener('click', open);
    else main.disabled = true;
    card.append(main);
    return card;
  }

  private driveCard(f: DriveFile): HTMLElement {
    const store = this.host.store;
    const isOpen = store.loc.kind === 'drive' && store.loc.fileId === f.id;
    const card = this.card(fileTitle(f.name), `${formatDate(f.modifiedTime)}${isOpen ? ' · otevřený' : ''}`, () =>
      isOpen ? this.host.continueCurrent() : void this.host.openDrive(f),
    );
    const more = btn('hub-more', '⋯', 'Další akce');
    const menu = (x: number, y: number) =>
      showContextMenu(x, y, [
        { label: 'Otevřít', action: () => card.querySelector<HTMLButtonElement>('.hub-open')?.click() },
        {
          label: 'Přesunout do koše na Disku',
          danger: true,
          disabled: isOpen,
          action: async () => {
            if (await this.host.trashDrive(f)) void this.reload();
          },
        },
      ]);
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      menu(r.left, r.bottom + 4);
    });
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      menu(e.clientX, e.clientY);
    });
    card.append(more);
    return card;
  }
}
