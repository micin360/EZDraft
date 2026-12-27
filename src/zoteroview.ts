/**
 * Zotero in the UI (#285, D-193): the section „Zotero“ of Nastavení (the read-only key: put in and checked,
 * taken out; on the desktop also reading the Zotero program on this computer) and, in Rešerše, „Import ze
 * Zotera…“ (a dialog: library, collection, items to tick or the whole collection) and „Aktualizovat ze
 * Zotera“ (new and changed, never deletes). Everything from Zotero goes into the DOM as text only.
 */
import { OTHER_PROJECT } from './askdelete';
import { openModal } from './focusreturn';
import { sameProjectStill } from './projectturn';
import type { Project } from './types';
import { getSetting, setSetting } from './settings';
import type { SettingsSection } from './settingsview';
import { isTauri, notify } from './fileio';
import { secretStore, SecretError, validSecret } from './secrets';
import {
  addSummary,
  applyZotero,
  desktopTransport,
  emptySummary,
  readEntries,
  readUpdate,
  ZOTERO_LOCAL_PATH,
  IMPORT_MAX_ITEMS,
  webTransport,
  ZoteroClient,
  ZoteroError,
  zoteroLinks,
  zoteroSummaryText,
  type ZoteroCollection,
  type ZoteroLibrary,
  type ZoteroListItem,
  type ZoteroSource,
  type ZoteroTransport,
} from './zotero';

/** Where Zotero's read-only key is made (shown as text – the app opens no other page for it). */
export const KEY_PAGE = 'www.zotero.org/settings/keys/new';

let transportOverride: ZoteroTransport | null = null;
/** Tests: a fake Zotero instead of the real one. */
export function setZoteroTransport(t: ZoteroTransport | null) {
  transportOverride = t;
}
const transport = (): ZoteroTransport => transportOverride ?? (isTauri() ? desktopTransport() : webTransport());

const errText = (e: unknown): string => (e instanceof ZoteroError || e instanceof SecretError ? e.message : 'Neočekávaná chyba při čtení Zotera.');

/** A key found to be able to write (D-193) is taken out of this device at once, wherever it is found. */
async function dropWriteKey(e: unknown) {
  if (e instanceof ZoteroError && e.kind === 'write-key') await secretStore().remove('zotero').catch(() => undefined);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function button(cls: string, text: string): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  return b;
}
function option(text: string, value: string): HTMLOptionElement {
  const o = document.createElement('option');
  o.textContent = text;
  o.value = value;
  return o;
}
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

/** The sources this device can read now: the account (a key is in), the local program (desktop, turned on). */
export async function zoteroSources(): Promise<ZoteroSource[]> {
  const out: ZoteroSource[] = [];
  try {
    if (await secretStore().has('zotero')) out.push('web');
  } catch {
    /* the keychain not available: no account source */
  }
  if ((isTauri() || transportOverride) && getSetting('zoteroLocal') === 'on') out.push('local');
  return out;
}

// ------------------------------------------------------------------ Nastavení → Zotero

export function zoteroSettingsSection(): SettingsSection {
  let state: HTMLElement;
  let input: HTMLInputElement;
  let save: HTMLButtonElement;
  let off: HTMLButtonElement;
  let status: HTMLElement;
  const store = secretStore();
  const say = (text: string) => {
    status.textContent = '';
    requestAnimationFrame(() => (status.textContent = text));
  };
  const showState = (has: boolean) => {
    state.textContent = has ? (store.persistent ? 'Klíč je uložený v systémové klíčence tohoto počítače.' : 'Klíč je vložený – na webu platí jen do zavření stránky.') : 'Klíč ze zotero.org není vložený.';
    off.hidden = !has;
  };
  const refresh = async () => {
    try {
      showState(await store.has('zotero'));
    } catch (e) {
      showState(false);
      say(errText(e));
    }
  };
  const saveKey = async () => {
    // One check at a time (Enter while one runs only empties the field).
    if (save.disabled) return void (input.value = '');
    const value = input.value.trim();
    // The key never stays in the page: the field is emptied at once.
    input.value = '';
    if (!validSecret('zotero', value)) return say('Klíč ze zotero.org má 24 písmen a číslic. Zkopírujte ho celý.');
    save.disabled = true;
    say('Ověřuji klíč u Zotera…');
    try {
      await store.set('zotero', value);
      const libs = await new ZoteroClient(transport(), 'web').libraries();
      const groups = libs.filter((l) => l.lib !== 'u').length;
      showState(true);
      say(`Připojeno (jen čtení): ${libs.some((l) => l.lib === 'u') ? 'vaše knihovna' : 'bez vlastní knihovny'}${groups ? ` a ${plural(groups, 'skupinová knihovna', 'skupinové knihovny', 'skupinových knihoven')}` : ''}.`);
    } catch (e) {
      // A key that wasn't checked is not kept: one Zotero refuses, one that can write (D-193), and one that
      // couldn't be checked now (it may be one that can write) – put it in again when Zotero answers.
      await store.remove('zotero').catch(() => undefined);
      await refresh();
      const checked = e instanceof ZoteroError && (e.kind === 'bad-key' || e.kind === 'write-key' || e.kind === 'no-library');
      say(checked || !(e instanceof ZoteroError) ? errText(e) : `Klíč se nepodařilo ověřit, a proto se neuložil: ${e.message} Vložte ho znovu, až bude Zotero dostupné.`);
    } finally {
      save.disabled = false;
    }
  };
  return {
    build() {
      const sec = el('section', 'set-sec zt-set');
      sec.setAttribute('aria-labelledby', 'set-h-zotero');
      const h = el('h3', '', 'Zotero');
      h.id = 'set-h-zotero';
      const intro = el(
        'p',
        'muted small',
        `Zdroje a citáty (zvýraznění z PDF, poznámky) z vaší knihovny Zotero do Rešerše. Na zotero.org si vytvořte klíč jen pro čtení (${KEY_PAGE}): zaškrtněte jen „Allow library access“ (a „Allow notes access“), u skupin „Read Only“ – zápis nechte vypnutý. Klíč se nesdílí se spolupracovníky a není součástí projektu.`,
      );
      state = el('p', 'small zt-state');
      const row = el('div', 'zt-key');
      const lab = el('label', 'zt-key-label', 'Klíč ze zotero.org ');
      input = el('input', 'bible-input zt-key-input');
      input.type = 'password';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.maxLength = 64;
      input.setAttribute('autocapitalize', 'off');
      lab.append(input);
      save = button('btn', 'Uložit a ověřit');
      save.addEventListener('click', () => void saveKey());
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void saveKey();
        }
      });
      off = button('btn', 'Odpojit');
      off.title = 'Smaže klíč z tohoto zařízení';
      off.addEventListener('click', async () => {
        try {
          await store.remove('zotero');
          showState(false);
          say(store.persistent ? 'Klíč je smazaný ze systémové klíčenky.' : 'Klíč je zapomenutý.');
        } catch (e) {
          say(errText(e));
        }
      });
      row.append(lab, save, off);
      sec.append(h, intro, state, row);
      if (isTauri() || transportOverride) {
        const local = el('label', 'zt-local');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = getSetting('zoteroLocal') === 'on';
        cb.addEventListener('change', () => setSetting('zoteroLocal', cb.checked ? 'on' : 'off'));
        local.append(cb, ' Číst také z programu Zotero v tomto počítači (bez účtu a klíče)');
        const how = el('p', 'muted small', `Zotero musí běžet a mít zapnuté propojení: ${ZOTERO_LOCAL_PATH}.`);
        sec.append(local, how);
      }
      status = el('p', 'small');
      status.setAttribute('role', 'status');
      sec.append(status);
      return sec;
    },
    refresh() {
      status.textContent = '';
      input.value = '';
      void refresh();
    },
  };
}

// ------------------------------------------------------------------ Rešerše

/** What the dialogs need of the Rešerše workspace. */
export interface ZoteroHost {
  project(): Project;
  readOnly(): boolean;
  /** One step of Zpět; false = nothing changed. */
  edit(f: (p: Project) => unknown): boolean;
  /** After an import / update: show the sources. */
  done(): void;
  say(text: string): void;
  openSettings(): void;
}

const sourceLabel = (s: ZoteroSource) => (s === 'web' ? 'Účet zotero.org' : 'Program Zotero v tomto počítači');

async function needSources(host: ZoteroHost): Promise<ZoteroSource[] | null> {
  const sources = await zoteroSources();
  if (sources.length) return sources;
  const { chooseAction } = await import('./promptdialog');
  const go = await chooseAction(
    'Zotero není připojené',
    `Vložte v Nastavení → Zotero klíč jen pro čtení ze zotero.org${isTauri() ? ', nebo zapněte čtení z programu Zotero v tomto počítači' : ''}.`,
    [{ value: 'settings', label: 'Otevřít Nastavení' }],
  );
  if (go) host.openSettings();
  return null;
}

/** A modal dialog with a title, a body, a status line and buttons; closing it cancels what runs. */
function dialog(title: string) {
  const d = el('dialog', 'zt-dialog');
  d.setAttribute('aria-labelledby', 'zt-title');
  const h2 = el('h2', '', title);
  h2.id = 'zt-title';
  const body = el('div', 'zt-body');
  const status = el('p', 'small zt-status');
  status.setAttribute('role', 'status');
  const actions = el('div', 'dlg-actions');
  const cancel = button('btn', 'Zrušit');
  cancel.addEventListener('click', () => d.close());
  actions.append(cancel);
  d.append(h2, body, status, actions);
  const state = { closed: false };
  d.addEventListener('close', () => {
    state.closed = true;
    d.remove();
  });
  document.body.append(d);
  openModal(d);
  /** A transport that stops once the dialog is closed (no more requests). */
  const guarded = (t: ZoteroTransport): ZoteroTransport => (s, p, q) => (state.closed ? Promise.reject(new ZoteroError('refused')) : t(s, p, q));
  return { d, body, status, actions, cancel, state, guarded };
}

/** „Import ze Zotera…“: the dialog. */
export async function openZoteroImport(host: ZoteroHost): Promise<void> {
  if (host.readOnly()) return;
  const still = sameProjectStill(); // (#775)
  const sources = await needSources(host);
  if (!sources) return;
  const dlg = dialog('Import ze Zotera');
  const { body, status, actions, state } = dlg;
  const ok = button('btn primary', 'Importovat');
  ok.disabled = true;
  actions.append(ok);

  const top = el('div', 'zt-top');
  const srcSel = el('select', 'bible-input zt-source');
  srcSel.setAttribute('aria-label', 'Odkud číst');
  for (const s of sources) srcSel.append(option(sourceLabel(s), s));
  srcSel.hidden = sources.length < 2;
  const libSel = el('select', 'bible-input zt-lib');
  libSel.setAttribute('aria-label', 'Knihovna');
  const search = el('input', 'bible-input zt-search');
  search.type = 'search';
  search.placeholder = 'Hledat název, autora, rok…';
  search.setAttribute('aria-label', 'Hledat v Zoteru');
  top.append(srcSel, libSel, search);

  const cols = el('ul', 'zt-colls');
  cols.setAttribute('aria-label', 'Sbírky');
  const items = el('ul', 'zt-items');
  items.setAttribute('aria-label', 'Položky');
  const more = button('btn zt-more', 'Načíst další');
  more.hidden = true;
  const main = el('div', 'zt-main');
  const right = el('div', 'zt-right');
  right.append(items, more);
  main.append(cols, right);
  const wholeLab = el('label', 'zt-whole');
  const whole = el('input');
  whole.type = 'checkbox';
  wholeLab.append(whole, ' Importovat celou sbírku (aktualizace pak doplní i její nové položky)');
  wholeLab.hidden = true;
  body.append(top, main, wholeLab);

  let client: ZoteroClient | null = null;
  let lib = '';
  let coll = '';
  let loaded: ZoteroListItem[] = [];
  let total = 0;
  const picked = new Set<string>();
  let seq = 0;
  const setStatus = (t: string) => (status.textContent = t);
  const fail = (e: unknown) => {
    if (!state.closed) setStatus(errText(e));
  };
  const count = () => {
    const n = whole.checked && coll ? 0 : picked.size;
    ok.disabled = !(n || (whole.checked && coll));
    ok.textContent = whole.checked && coll ? 'Importovat sbírku' : n ? `Importovat (${n})` : 'Importovat';
  };
  const newClient = () =>
    new ZoteroClient(dlg.guarded(transport()), srcSel.value as ZoteroSource, {
      onWait: (s) => !state.closed && setStatus(`Zotero žádá o pauzu – čekám ${s} s…`),
    });

  const renderItems = () => {
    items.replaceChildren(
      ...loaded.map((it) => {
        const li = el('li', 'zt-item');
        const lab = el('label');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = picked.has(it.key);
        cb.disabled = whole.checked && !!coll;
        cb.addEventListener('change', () => {
          if (cb.checked) picked.add(it.key);
          else picked.delete(it.key);
          count();
        });
        const t = el('span', 'zt-item-title', it.title);
        const meta = el('span', 'muted small zt-item-meta', [it.creators, it.year].filter(Boolean).join(' · '));
        lab.append(cb, t, meta);
        li.append(lab);
        return li;
      }),
    );
    if (!loaded.length) items.append(el('li', 'muted small', 'Žádné položky.'));
    more.hidden = loaded.length >= total;
  };
  const loadItems = async (append = false) => {
    if (!client) return;
    const mine = ++seq;
    setStatus('Načítám položky…');
    try {
      const r = await client.listItems(lib, { coll: coll || undefined, q: search.value, start: append ? loaded.length : 0 });
      if (mine !== seq || state.closed) return;
      loaded = append ? [...loaded, ...r.items.filter((x) => !loaded.some((y) => y.key === x.key))] : r.items;
      total = r.total;
      renderItems();
      setStatus(`${plural(total, 'položka', 'položky', 'položek')}${picked.size ? `, vybráno ${picked.size}` : ''}.`);
    } catch (e) {
      if (mine === seq) fail(e);
    }
  };
  const renderColls = (list: ZoteroCollection[]) => {
    const kids = new Map<string, ZoteroCollection[]>();
    for (const c of list) {
      const p = c.parent && list.some((x) => x.key === c.parent) ? c.parent : '';
      kids.set(p, [...(kids.get(p) ?? []), c]);
    }
    const rows: HTMLLIElement[] = [];
    const add = (key: string, name: string, depth: number) => {
      const li = el('li', 'zt-coll');
      const b = button('zt-coll-btn', name);
      b.style.paddingInlineStart = `${0.5 + Math.min(depth, 8) * 0.9}em`;
      b.setAttribute('aria-pressed', String(key === coll));
      b.addEventListener('click', () => {
        coll = key;
        for (const x of cols.querySelectorAll('.zt-coll-btn')) x.setAttribute('aria-pressed', String(x === b));
        wholeLab.hidden = !coll;
        if (!coll) whole.checked = false;
        count();
        void loadItems();
      });
      li.append(b);
      rows.push(li);
    };
    add('', 'Celá knihovna', 0);
    const walk = (parent: string, depth: number, seen: Set<string>) => {
      for (const c of (kids.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'cs'))) {
        if (seen.has(c.key)) continue;
        seen.add(c.key);
        add(c.key, c.name, depth);
        walk(c.key, depth + 1, seen);
      }
    };
    walk('', 1, new Set());
    cols.replaceChildren(...rows);
  };
  const openLib = async () => {
    lib = libSel.value;
    coll = '';
    picked.clear();
    whole.checked = false;
    wholeLab.hidden = true;
    count();
    if (!client || !lib) return;
    try {
      renderColls(await client.collections(lib));
    } catch (e) {
      renderColls([]);
      fail(e);
    }
    await loadItems();
  };
  const openSource = async () => {
    client = newClient();
    libSel.replaceChildren();
    cols.replaceChildren();
    items.replaceChildren();
    setStatus('Připojuji se k Zoteru…');
    let libs: ZoteroLibrary[];
    try {
      libs = await client.libraries();
    } catch (e) {
      await dropWriteKey(e);
      return fail(e);
    }
    if (state.closed) return;
    for (const l of libs) libSel.append(option(l.name, l.lib));
    libSel.hidden = libs.length < 2;
    await openLib();
  };
  srcSel.addEventListener('change', () => void openSource());
  libSel.addEventListener('change', () => void openLib());
  let timer: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void loadItems(), 400);
  });
  more.addEventListener('click', () => void loadItems(true));
  whole.addEventListener('change', () => {
    count();
    renderItems();
  });
  /** While an import reads, the choice (source, library, collection, items) can't change under it. */
  const lock = (on: boolean) => {
    for (const x of [srcSel, libSel, search, whole, more, ...cols.querySelectorAll('button'), ...items.querySelectorAll('input')] as (HTMLInputElement | HTMLButtonElement | HTMLSelectElement)[]) x.disabled = on;
  };
  ok.addEventListener('click', async () => {
    if (!client || host.readOnly()) return;
    // What the import is of – taken now, not read again after a wait.
    const [K, L, C] = [client, lib, coll];
    const byColl = whole.checked && !!C;
    if (!byColl && picked.size > IMPORT_MAX_ITEMS) return void setStatus(`Vyberte nejvýš ${IMPORT_MAX_ITEMS} položek najednou.`);
    const keys0 = [...picked];
    ok.disabled = true;
    lock(true);
    try {
      setStatus('Načítám položky ze Zotera…');
      const keys = byColl ? await K.collectionKeys(L, C) : keys0;
      const res = await readEntries(K, L, keys, byColl ? C : undefined, (done, all) => !state.closed && setStatus(`Načítám ${done} / ${all}…`));
      if (state.closed) return;
      let sum = emptySummary();
      if (!still()) return void setStatus(OTHER_PROJECT);
      if (host.readOnly()) return void setStatus('Projekt je teď jen ke čtení – nic se nezapsalo.');
      host.edit((p) => (sum = applyZotero(p, L, res.entries, undefined, K.libVersion(L), new Set(byColl ? [C] : []))));
      if (res.skipped) sum.errors.push(`${plural(res.skipped, 'položka není zdroj', 'položky nejsou zdroje', 'položek nejsou zdroje')} (samostatná poznámka nebo příloha) – vynecháno.`);
      if (res.error) sum.errors.push(res.error);
      dlg.d.close();
      host.done();
      host.say(`${zoteroSummaryText(sum)} Celý import vrátíte jedním Zpět (Ctrl+Z).`);
    } catch (e) {
      await dropWriteKey(e);
      fail(e);
    } finally {
      if (!state.closed) {
        lock(false);
        renderItems();
        count();
      }
    }
  });
  await openSource();
}

/** „Aktualizovat ze Zotera“: new and changed of every library the project links to – never deletes. */
export async function zoteroUpdate(host: ZoteroHost): Promise<void> {
  if (host.readOnly()) return;
  const still = sameProjectStill(); // (#775)
  if (!zoteroLinks(host.project()).size) return void notify('V rešerši nejsou žádné zdroje ze Zotera. Nejdřív je importujte („Zotero ▾ → Import ze Zotera…“).');
  const sources = await needSources(host);
  if (!sources) return;
  const source = sources[0];
  const dlg = dialog('Aktualizace ze Zotera');
  const { status, state } = dlg;
  dlg.body.append(el('p', 'small', `Čtu z: ${sourceLabel(source)}. Doplní se nové a změněné; nic se nemaže. Co jste v EZDraftu upravili, zůstane.`));
  const client = new ZoteroClient(dlg.guarded(transport()), source, { onWait: (s) => !state.closed && (status.textContent = `Zotero žádá o pauzu – čekám ${s} s…`) });
  try {
    status.textContent = 'Připojuji se k Zoteru…';
    const libs = await readUpdate(client, host.project(), (done, all) => !state.closed && (status.textContent = `Načítám ${done} / ${all}…`));
    if (state.closed) return;
    if (!still()) return void (status.textContent = OTHER_PROJECT);
    if (host.readOnly()) return void (status.textContent = 'Projekt je teď jen ke čtení – nic se nezapsalo.');
    let sum = emptySummary();
    host.edit((p) => {
      for (const l of libs) sum = addSummary(sum, applyZotero(p, l.lib, l.entries, undefined, l.lv, l.listed));
    });
    for (const l of libs) if (l.error) sum.errors.push(l.error);
    dlg.d.close();
    host.done();
    host.say(`${zoteroSummaryText(sum)}${sum.added + sum.updated + sum.quotes + sum.quotesUpdated ? ' Celou aktualizaci vrátíte jedním Zpět (Ctrl+Z).' : ''}`);
  } catch (e) {
    await dropWriteKey(e);
    if (!state.closed) status.textContent = errText(e);
  }
}
