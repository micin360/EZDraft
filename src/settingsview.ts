/**
 * The „Nastavení“ dialog (D-067): preferences of this device (and the project's shot option – #271, D-144) – the author's name and what happens to
 * „Vybrat“ when the canvas is left – applied at once. And the bar asking about „Vybrat“ on leaving the
 * canvas (non-modal, no time limit).
 */
import { announce } from './announce';
import { openModal } from './focusreturn';
import { getSetting, setSetting, type SelectLeave, type SheetStart, type ThemePref } from './settings';
import { NO_CLOUD } from './cloud/nocloud';
import { authorSlot, getAuthor, setAuthor } from './identity';
import type { PageRules } from './paginate';
import { BREAKS, DUAL_SPLITS, WIDTHS } from './pagerules';
import { FORMATS, type FormatId } from './scriptformats';

let dlg: HTMLDialogElement | null = null;

/** The outcome of a page change: applied (or none to make), false = refused, a Promise = asked first. */
type Applied = boolean | Promise<boolean> | undefined;

/** Options of the open project (#271, D-144) – not of this device: they travel with the project. */
export interface ProjectSettings {
  orphanMode(): 'keep' | 'delete';
  setOrphanMode(mode: 'keep' | 'delete'): void;
  /** The project keeps the standard page layout (#281, D-148). */
  keepStandard(): boolean;
  /** These four: false = refused, a Promise = asked first (locked pages, #345) – declined = false. */
  setKeepStandard(keep: boolean): Applied;
  /** The width preset and the sentence rule of the pages (#298). */
  pageRules(): PageRules;
  setPageWidth(width: 60 | 61): Applied;
  setBreakAnywhere(anywhere: boolean): Applied;
  /** A dual dialogue may break across pages (#350, D-170). */
  setSplitDual(split: boolean): Applied;
  /** The format template (#356, D-178); `formatLocked` = why it can't be changed now (locked pages), else null. */
  format?(): FormatId;
  formatLocked?(): string | null;
  setFormat?(id: FormatId): Applied;
  readOnly(): boolean;
}
let projectSettings: ProjectSettings | null = null;
export function registerProjectSettings(p: ProjectSettings) {
  projectSettings = p;
}

/** A build without the cloud (#668): what concerns Google Drive can't be set here (what is stored stays). */
let noCloud = false;
export function settingsWithoutCloud() {
  noCloud = true;
}

/** A section another module adds (D-164: Knihovny projektů on the desktop): built once, refreshed at every opening. */
export interface SettingsSection {
  build(): HTMLElement;
  refresh?(): void;
}
const extraSections: { s: SettingsSection; el: HTMLElement | null }[] = [];
export function registerSettingsSection(s: SettingsSection) {
  extraSections.push({ s, el: null });
}

const ORPHANS: ['keep' | 'delete', string, string][] = [
  ['keep', 'Zachovat', 'Záběry zůstanou v pracovišti Záběry ve skupině „Záběry bez scény“ – můžete je přiřadit jiné scéně, nebo smazat.'],
  ['delete', 'Smazat se scénou', 'Záběry se smažou spolu se scénou; Zpět (Ctrl+Z) ve scénáři vrátí scénu i její záběry.'],
];

const LAYOUTS: ['fit' | 'std', string, string][] = [
  ['fit', 'Smí přizpůsobit rozvržení', 'Tlačítko „Přizpůsobit automaticky“ (Soubor › Stránky) mírně upraví okraje a řádkování, aby scénář měl cílový počet stran.'],
  ['std', 'Zachovat standard', 'Strany se vždy počítají podle standardu (okraje 1″, 6 řádků na palec); cíl a porovnání zůstanou vidět.'],
];

const SHEETS: [SheetStart, string, string][] = [
  ['remember', 'Pamatovat poslední výšku', 'Panel se otevře ve výšce, kterou jste naposledy nastavili táhlem.'],
  ['low', 'Vždy nízko (30 %)', 'Plátno zůstane co nejvíc vidět.'],
  ['mid', 'Vždy středně (55 %)', 'Víc místa na úpravy kartičky.'],
];

/** Smart punctuation (#299): what replaces what – by the script's language. */
const SMART_PUNCT_HINT = 'Rovné uvozovky a dvě pomlčky (--) se nahradí: česky „ “ ‚ ‘ a –, anglicky “ ” ‘ ’ a —.';

const THEMES: [ThemePref, string, string][] = [
  ['system', 'Podle systému', 'Světlý nebo tmavý podle nastavení zařízení.'],
  ['light', 'Světlý', ''],
  ['dark', 'Tmavý', 'Stránka scénáře zůstává bílá.'],
];

const CHOICES: [SelectLeave, string, string][] = [
  ['ask', 'Zeptat se', 'Pruh dole nabídne vypnutí (nejvýš jednou za zapnutí).'],
  ['off', 'Vždy vypnout', 'Při odchodu z plátna se „Vybrat“ vypne.'],
  ['keep', 'Nechat zapnuté', 'Režim zůstane zapnutý i po návratu na plátno.'],
];

function build(): HTMLDialogElement {
  const d = document.createElement('dialog');
  d.className = 'settings-dialog';
  d.setAttribute('aria-labelledby', 'set-title');
  // Static markup only – the name goes in through .value.
  d.innerHTML = `
    <form method="dialog" class="set-form">
      <header class="set-head">
        <h2 id="set-title">Nastavení</h2>
        <button class="btn icon" value="close" aria-label="Zavřít nastavení">×</button>
      </header>
      <div class="set-body">
        <section class="set-sec" aria-labelledby="set-h-author">
          <h3 id="set-h-author">Autor</h3>
          <label class="set-field">
            <span>Vaše jméno</span>
            <input type="text" name="author" maxlength="100" autocomplete="name" aria-describedby="set-author-hint">
          </label>
          <p id="set-author-hint" class="muted small">Zobrazí se u vašich poznámek, komentářů a v seznamu konfliktů; uvidí ho tým. Prázdné pole = bez jména.</p>
        </section>
        <section class="set-sec" aria-labelledby="set-h-theme">
          <h3 id="set-h-theme">Vzhled</h3>
          <fieldset class="set-radios">
            <legend>Motiv aplikace</legend>
            ${THEMES.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="theme" value="${v}"><span><b>${title}</b>${hint ? `<small>${hint}</small>` : ''}</span></label>`,
            ).join('')}
          </fieldset>
        </section>
        <section class="set-sec" aria-labelledby="set-h-typing">
          <h3 id="set-h-typing">Psaní scénáře</h3>
          <label class="set-radio"><input type="checkbox" name="autoCapitalize" aria-describedby="set-typing-hint"><span><b>Automatická velká písmena</b><small>První písmeno věty v akci a dialogu.</small></span></label>
          <label class="set-radio"><input type="checkbox" name="smartPunctuation" aria-describedby="set-typing-hint"><span><b>Typografické uvozovky a pomlčky</b><small>${SMART_PUNCT_HINT}</small></span></label>
          <label class="set-radio"><input type="checkbox" name="focusFullscreen"><span><b>Režim soustředění na celou obrazovku</b><small>Režim soustředění (Ctrl+Shift+F) přepne i okno na celou obrazovku; po ukončení se vrátí.</small></span></label>
          <p id="set-typing-hint" class="muted small">Platí jen pro nově psaný text – napsaný ani vložený text se nemění. Náhradu vrátí Zpět (Ctrl+Z), zůstane napsaný znak.</p>
          <fieldset class="set-radios">
            <legend>Lišta formátování (tučné, kurzíva, podtržení, přeškrtnutí, zvýraznění)</legend>
            <label class="set-radio"><input type="radio" name="formatBar" value="bottom"><span><b>Lišta dole</b><small>Vždy po ruce pod scénářem.</small></span></label>
            <label class="set-radio"><input type="radio" name="formatBar" value="bubble"><span><b>Bublina nad výběrem</b><small>Ukáže se jen nad vybraným textem.</small></span></label>
            <label class="set-radio"><input type="radio" name="formatBar" value="off"><span><b>Skrýt</b><small>Zkratky (Ctrl+B, Ctrl+I, Ctrl+U, Ctrl+Shift+X, Ctrl+Shift+A) a paleta příkazů (Ctrl+K) fungují dál.</small></span></label>
          </fieldset>
        </section>
        <section class="set-sec" aria-labelledby="set-h-versions">
          <h3 id="set-h-versions">Verze projektu</h3>
          <label class="set-radio"><input type="checkbox" name="autoVersions" aria-describedby="set-versions-hint"><span><b>Automatické verze</b></span></label>
          <p id="set-versions-hint" class="muted small">Při otevření projektu, během psaní (nejvýš jednou za hodinu) a před sloučením změn z jiného zařízení se v tomto zařízení uloží verze projektu (Soubor → Verze projektu…). Pojmenované verze se ukládají vždy.</p>
          <label class="set-radio"><input type="checkbox" name="driveVersions" aria-describedby="set-drive-versions-hint"><span><b>Verze na Google Disku</b></span></label>
          <p id="set-drive-versions-hint" class="muted small">U projektů na vašem Google Disku se pojmenované verze a jedna automatická denně uloží i na Disk (složka „AIDraft – verze projektů“, odděleně od složky AIDraft), takže je neztratíte se zařízením. Nejvýš 200 MB na projekt a nikdy na úkor místa pro samotné projekty. U sdílených projektů zůstávají verze jen v tomto zařízení.</p>
        </section>
        <section class="set-sec" aria-labelledby="set-h-canvas">
          <h3 id="set-h-canvas">Plátno Beat Boardu</h3>
          <fieldset class="set-radios">
            <legend>Když opustíte plátno se zapnutým „Vybrat“</legend>
            ${CHOICES.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="selectLeave" value="${v}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
          <fieldset class="set-radios">
            <legend>Panel Vlastnosti v úzkém okně se po výběru kartičky otevře</legend>
            ${SHEETS.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="sheet" value="${v}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
        </section>
        <section class="set-sec" aria-labelledby="set-h-shots">
          <h3 id="set-h-shots">Záběry – tento projekt</h3>
          <fieldset class="set-radios">
            <legend>Když ve scénáři smažete scénu, její záběry</legend>
            ${ORPHANS.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="shotOrphans" value="${v}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
          <p class="muted small">Platí pro celý projekt a pro všechny, kdo na něm pracují (uloží se s projektem).</p>
        </section>
        <section class="set-sec" aria-labelledby="set-h-pages">
          <h3 id="set-h-pages">Stránky – tento projekt</h3>
          <fieldset class="set-radios">
            <legend>Rozvržení stránek a cílový počet stran</legend>
            ${LAYOUTS.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="pageLayout" value="${v}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
          <fieldset class="set-radios">
            <legend>Šablona formátu</legend>
            ${FORMATS.map(
              (f) => `<label class="set-radio"><input type="radio" name="pageFormat" value="${f.id}"><span><b>${f.name}</b><small>${f.hint}</small></span></label>`,
            ).join('')}
            <p class="muted small set-format-lock" hidden></p>
          </fieldset>
          <fieldset class="set-radios">
            <legend>Šířka řádku akce</legend>
            ${WIDTHS.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="pageWidth" value="${v}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
          <fieldset class="set-radios">
            <legend>Dělení akce, obecného textu a dialogu přes stranu</legend>
            ${BREAKS.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="pageBreak" value="${v ? 'any' : 'sentence'}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
          <fieldset class="set-radios">
            <legend>Dvojitý dialog přes stranu</legend>
            ${DUAL_SPLITS.map(
              ([v, title, hint]) =>
                `<label class="set-radio"><input type="radio" name="dualSplit" value="${v ? 'split' : 'whole'}"><span><b>${title}</b><small>${hint}</small></span></label>`,
            ).join('')}
          </fieldset>
          <p class="muted small">Platí pro celý projekt a všechny, kdo na něm pracují – čísla stran pak sedí v tisku i u kolegů. Změnu vrátí Zpět (Ctrl+Z) ve scénáři.</p>
        </section>
        <p class="set-error" hidden>Nastavení se v tomto zařízení nepodařilo uložit (úložiště prohlížeče je plné nebo nedostupné) – platí do zavření aplikace.</p>
      </div>
      <footer class="set-foot">
        <span class="muted small">Platí jen na tomto zařízení – kromě částí Záběry a Stránky, které patří k projektu.</span>
        <button class="btn primary" value="close">Hotovo</button>
      </footer>
    </form>`;
  const err = d.querySelector<HTMLElement>('.set-error')!;
  const stored = (ok: boolean) => {
    if (ok) return;
    err.hidden = false;
    announce(err.textContent ?? '', { urgent: true });
  };
  const author = d.querySelector<HTMLInputElement>('input[name="author"]')!;
  const saveAuthor = () => {
    // Another account signed in meanwhile: what is in the field is not its name.
    if (authorSlot() !== authorOf) return fillAuthor(d);
    if (author.value.trim() !== getAuthor()) stored(setAuthor(author.value));
  };
  author.addEventListener('change', saveAuthor);
  d.addEventListener('close', saveAuthor);
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="selectLeave"]')) {
    r.addEventListener('change', () => {
      if (r.checked) stored(setSetting('canvasSelectLeave', r.value as SelectLeave));
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="theme"]')) {
    r.addEventListener('change', () => {
      if (r.checked) stored(setSetting('theme', r.value as ThemePref));
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="sheet"]')) {
    r.addEventListener('change', () => {
      if (r.checked) stored(setSetting('inspectorSheet', r.value as SheetStart));
    });
  }
  const autoVersions = d.querySelector<HTMLInputElement>('input[name="autoVersions"]')!;
  autoVersions.addEventListener('change', () => stored(setSetting('autoVersions', autoVersions.checked ? 'on' : 'off')));
  for (const k of ['autoCapitalize', 'smartPunctuation'] as const) {
    const box = d.querySelector<HTMLInputElement>(`input[name="${k}"]`)!;
    box.addEventListener('change', () => stored(setSetting(k, box.checked ? 'on' : 'off')));
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="formatBar"]')) {
    r.addEventListener('change', () => {
      if (r.checked) stored(setSetting('formatBar', r.value === 'bubble' ? 'bubble' : r.value === 'off' ? 'off' : 'bottom'));
    });
  }
  const focusFull = d.querySelector<HTMLInputElement>('input[name="focusFullscreen"]')!;
  focusFull.addEventListener('change', () => stored(setSetting('focusFullscreen', focusFull.checked ? 'on' : 'off')));
  const driveVersions = d.querySelector<HTMLInputElement>('input[name="driveVersions"]')!;
  if (noCloud) {
    driveVersions.disabled = true;
    d.querySelector('#set-drive-versions-hint')!.textContent = NO_CLOUD;
  }
  driveVersions.addEventListener('change', () => stored(setSetting('driveVersions', driveVersions.checked ? 'on' : 'off')));
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="shotOrphans"]')) {
    r.addEventListener('change', () => {
      if (r.checked) projectSettings?.setOrphanMode(r.value === 'delete' ? 'delete' : 'keep');
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageLayout"]')) {
    r.addEventListener('change', () => {
      if (r.checked) settled(projectSettings?.setKeepStandard(r.value === 'std'));
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageFormat"]')) {
    r.addEventListener('change', () => {
      if (r.checked) settled(projectSettings?.setFormat?.(r.value as FormatId));
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageWidth"]')) {
    r.addEventListener('change', () => {
      if (r.checked) settled(projectSettings?.setPageWidth(r.value === '61' ? 61 : 60));
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageBreak"]')) {
    r.addEventListener('change', () => {
      if (r.checked) settled(projectSettings?.setBreakAnywhere(r.value === 'any'));
    });
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="dualSplit"]')) {
    r.addEventListener('change', () => {
      if (r.checked) settled(projectSettings?.setSplitDual(r.value === 'split'));
    });
  }
  // Other modules' sections, before the error line.
  for (const x of extraSections) {
    x.el = x.s.build();
    err.before(x.el);
  }
  // A click on the backdrop closes it (like the other dialogs).
  d.addEventListener('click', (e) => e.target === d && d.close());
  document.body.append(d);
  return d;
}

/** Whose name the field shows (`authorSlot`). */
let authorOf = '';
function fillAuthor(d: HTMLDialogElement) {
  authorOf = authorSlot();
  d.querySelector<HTMLInputElement>('input[name="author"]')!.value = getAuthor();
}

/** Another account (or none) is signed in: the open settings show its name (#606). */
export function settingsAccountChanged() {
  if (dlg?.open && authorSlot() !== authorOf) fillAuthor(dlg);
}

/** Opens the settings (Soubor ▾ → Nastavení…, Ctrl+, , ⚙ in the Hub); always filled with what is stored now. */
export function openSettings(focus?: 'selectLeave' | 'pages') {
  dlg ??= build();
  const d = dlg;
  if (d.open) return;
  d.querySelector<HTMLElement>('.set-error')!.hidden = true;
  fillAuthor(d);
  const cur = getSetting('canvasSelectLeave');
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="selectLeave"]')) r.checked = r.value === cur;
  const theme = getSetting('theme');
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="theme"]')) r.checked = r.value === theme;
  d.querySelector<HTMLInputElement>('input[name="autoVersions"]')!.checked = getSetting('autoVersions') === 'on';
  d.querySelector<HTMLInputElement>('input[name="driveVersions"]')!.checked = getSetting('driveVersions') === 'on';
  for (const k of ['autoCapitalize', 'smartPunctuation'] as const) d.querySelector<HTMLInputElement>(`input[name="${k}"]`)!.checked = getSetting(k) === 'on';
  d.querySelector<HTMLInputElement>('input[name="focusFullscreen"]')!.checked = getSetting('focusFullscreen') === 'on';
  const bar = getSetting('formatBar');
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="formatBar"]')) r.checked = r.value === bar;
  const sheet = getSetting('inspectorSheet');
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="sheet"]')) r.checked = r.value === sheet;
  const orphans = projectSettings?.orphanMode() ?? 'keep';
  const ro = !projectSettings || projectSettings.readOnly();
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="shotOrphans"]')) {
    r.checked = r.value === orphans;
    r.disabled = ro;
  }
  pageRadios(d, ro);
  for (const x of extraSections) {
    if (!x.el) {
      x.el = x.s.build();
      d.querySelector('.set-error')!.before(x.el);
    }
    x.s.refresh?.();
  }
  openModal(d);
  if (focus === 'pages') d.querySelector<HTMLInputElement>('input[name="pageLayout"]:checked')?.focus();
  else if (focus === 'selectLeave') d.querySelector<HTMLInputElement>('input[name="selectLeave"]:checked')?.focus();
  else d.querySelector<HTMLInputElement>('input[name="author"]')?.focus();
}

// ------------------------------------------------------------------ the bar about „Vybrat“

let bar: HTMLElement | null = null;
let answer: ((choice: 'off' | 'keep' | null) => void) | null = null;
/** Where the focus was when the bar appeared (back there after a choice made in the bar). */
let before: HTMLElement | null = null;
const BAR_TEXT = 'Na plátně zůstal zapnutý režim „Vybrat“. Vypnout ho?';

function buildBar(): HTMLElement {
  const b = document.createElement('div');
  b.className = 'notice notice-info select-notice';
  b.setAttribute('role', 'group');
  b.setAttribute('aria-label', 'Režim Vybrat');
  b.hidden = true;
  b.innerHTML = `
    <span class="notice-text"></span>
    <label class="notice-check"><input type="checkbox"> Zapamatovat si volbu</label>
    <button type="button" class="btn primary" data-choice="off">Vypnout</button>
    <button type="button" class="btn" data-choice="keep">Nechat zapnuté</button>
    <button type="button" class="btn" data-choice="settings">Nastavení</button>
    <button type="button" class="btn icon" data-choice="close" aria-label="Zavřít hlášení">×</button>`;
  const remember = b.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  b.addEventListener('click', (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>('[data-choice]')?.dataset.choice;
    if (!c) return;
    if (c === 'settings') {
      openSettings('selectLeave');
      return;
    }
    const choice = c === 'off' || c === 'keep' ? c : null;
    if (choice && remember.checked) setSetting('canvasSelectLeave', choice);
    finish(choice);
  });
  b.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      finish(null);
    }
  });
  // Above the status bar, like the merge notice.
  const status = document.getElementById('statusbar');
  if (status?.parentElement) status.parentElement.insertBefore(b, status);
  else document.body.append(b);
  return b;
}

function finish(choice: 'off' | 'keep' | null) {
  if (bar) {
    // A choice made in the bar: the focus back where it was (not lost on the page).
    if (bar.contains(document.activeElement) && before?.isConnected) before.focus();
    bar.hidden = true;
  }
  const a = answer;
  answer = null;
  a?.(choice);
}

/**
 * Shows the bar (focus stays where the user went); `onAnswer` gets 'off', 'keep' or null (closed /
 * dismissed – nothing changes). A bar still shown is replaced.
 */
export function askSelectLeave(onAnswer: (choice: 'off' | 'keep' | null) => void) {
  bar ??= buildBar();
  if (answer) finish(null);
  bar.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = false;
  answer = onAnswer;
  before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  bar.querySelector<HTMLElement>('.notice-text')!.textContent = BAR_TEXT;
  bar.hidden = false;
  announce(BAR_TEXT);
}

/** Back on the canvas (or the mode turned off there): the question is gone, nothing changes. */
export function dismissSelectLeave() {
  if (answer || (bar && !bar.hidden)) finish(null);
}

/** The page options' radios as the project has them (#281, #298, #350). */
function pageRadios(d: HTMLDialogElement, ro: boolean) {
  const std = projectSettings?.keepStandard() ? 'std' : 'fit';
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageLayout"]')) {
    r.checked = r.value === std;
    r.disabled = ro;
  }
  const format = projectSettings?.format?.() ?? 'eu';
  const lock = projectSettings?.formatLocked?.() ?? null;
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageFormat"]')) {
    r.checked = r.value === format;
    r.disabled = ro || !!lock;
  }
  const lockNote = d.querySelector<HTMLElement>('.set-format-lock');
  if (lockNote) {
    lockNote.textContent = lock ?? '';
    lockNote.hidden = !lock;
  }
  const rules = projectSettings?.pageRules() ?? { width: 60, anywhere: false, splitDual: false };
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageWidth"]')) {
    r.checked = r.value === String(rules.width);
    r.disabled = ro;
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="pageBreak"]')) {
    r.checked = r.value === (rules.anywhere ? 'any' : 'sentence');
    r.disabled = ro;
  }
  for (const r of d.querySelectorAll<HTMLInputElement>('input[name="dualSplit"]')) {
    r.checked = r.value === (rules.splitDual ? 'split' : 'whole');
    r.disabled = ro;
  }
}

/** A page change declined (locked pages asked first, #345) or refused: its radio back to the project's value. */
function settled(r: Applied) {
  void Promise.resolve(r).then((ok) => {
    if (ok === false && dlg) pageRadios(dlg, !projectSettings || projectSettings.readOnly());
  });
}
