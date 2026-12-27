/**
 * Branches in the app (#358, D-179): the dialog „Větve“ (make a branch, the main version's list of branches –
 * open, merge, archive, back from the archive; in a branch: merge into the main version, open it) and the merge
 * preview (changes of the script by paragraph – accept / reject, conflicts: main version / branch / both, the
 * branch's then an alternate). A merge is one step of the script's Zpět / Znovu; the other parts of the project
 * are merged as they are and go back only by restoring the version kept before the merge (said in the preview).
 * The host (main.ts) opens, reads and applies; nothing here writes another project's file.
 */
import { announce, describeDialog } from './announce';
import { holdsHere, NOW_READONLY, OTHER_PROJECT } from './askdelete';
import { openModal } from './focusreturn';
import { sameProjectStill } from './projectturn';
import { NewerVersion } from './caps';
import { altEntries, applyAltStep, diffAlts, tooLong } from './alts';
import {
  applyBranchStep,
  BRANCH_STATE_LABELS,
  branchBase,
  branchFileName,
  branchList,
  branchPlaces,
  cleanBranchName,
  findBranch,
  keepMergedBase,
  makeBranch,
  mergeBaseFor,
  nextBase,
  withMovedBase,
  addBranchRecord,
  recordMergedBranch,
  rememberMergedParts,
  rememberPlaces,
  setBranchState,
  staleBase,
  type BranchStep,
  type StaleBase,
} from './branches';
import { altBlocks, applyMerge, choicesOf, defaultChoice, itemsSummary, keptChoices, notMerged, outcomeOf, partBase, planAgain, usedChoices, type AgainPlan, type Choice, type MergeItem, type MergePlan, type Outcome } from './branchmerge';
import { findMarkers } from './conflicts';
import { errText } from './local/access';
import { damagedFileText, inBrackets } from './neterror';
import { localLockKey } from './local/projectlock';
import { imageKey } from './scriptimages';
import { sameContent } from './local/merge';
import { clipGraphemes } from './shorttext';
import { ALT_TEXT_MAX, ELEMENT_LABELS, normalizeProject, type Block, type BranchRecord, type BranchState, type Project } from './types';
import { wordDiff } from './versiondiff';

/** Keys of the merge preview (shown in tooltips; the dialog's own – no global shortcut). */
export const MERGE_KEYS = { accept: 'P', reject: 'O', both: 'B', merge: 'Ctrl+Enter' } as const;
/** Items drawn in the preview (the rest follow „Přijmout vše / Odmítnout vše“ – said). */
export const SHOW_MAX = 500;

export interface StepSideLike {
  undo(): void;
  redo(): void;
}

/** One file however its location key is written (a local path's letter case, separators – as its locks, #507). */
function sameFile(a: string, b: string | null): boolean {
  const k = (x: string) => (x.startsWith('local:') ? localLockKey(x.slice('local:'.length), '') : x);
  return b !== null && k(a) === k(b);
}

export interface BranchHost {
  /** The open project, with what was typed. */
  project(): Project;
  /** The open project's name and its location key (`local:…`, `drive:…`; null = unsaved / a colleague's). */
  name(): string;
  locKey(): string | null;
  /** Read-only now (another window, a viewer, a newer app): said by the host; true = refuse. */
  refused(): boolean;
  /** A colleague's shared project (a guest): a branch can't be made of it here. */
  guest(): boolean;
  /**
   * Shows `p` as a new unsaved project (the open one saved first); false = the user kept the open project.
   * Then saves it as a new project next to the location `near` (a folder beside it / the same Drive); the new
   * location key, or why it stayed unsaved.
   */
  openAsNew(p: Project, title: string, near: string): Promise<{ key: string } | { error: string } | null>;
  /** Opens the project at a location key in this window; false = not opened (said, or the user kept the open one). */
  openKey(key: string): Promise<boolean>;
  /** A project file's content at a location key, without opening it. */
  readKey(key: string): Promise<string>;
  /** A project file picked by the user (its location key when known); null = cancelled. */
  pickFile(): Promise<{ content: string; key?: string } | null>;
  /**
   * Rewrites the project file at a location key (the branch's base after its merge) through the store's checked
   * write; 'changed' / 'left' = the file is no longer what was merged, nothing written. Throws when it fails.
   */
  rewriteKey(key: string, change: (content: string) => string | null): Promise<'written' | 'changed' | 'left' | 'raced'>;
  /**
   * The project file at a location key is open in another running window of this device (#507: it would save
   * its own link over the moved base); null / false = not known / not open.
   */
  openElsewhere?(key: string): Promise<boolean | null>;
  /** Keeps the open project as a named version; false = not kept. */
  keepVersion(name: string): Promise<boolean>;
  /**
   * Applies a merged project as this window's own change: everything but the script as is, the script as one
   * step of Zpět / Znovu with `side`. Why not (read-only), or null.
   */
  applyMerged(p: Project, side: StepSideLike): string | null;
  /** Images of the merge's other versions too big for the project kept on this device (#35); throws when not kept. */
  keepImages(report: MergePlan['report']): Promise<void>;
  /** A change outside the script as a step of the script's Zpět / Znovu (archiving a branch). */
  recordSide(side: StepSideLike): void;
  changed(): void;
  author(): string;
  /** `urgent`: work not saved. */
  say(text: string, urgent?: boolean): void;
  prompt(title: string, label: string, value: string, ok: string): Promise<string | null>;
  confirm(message: string, ok: string): Promise<boolean>;
}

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
const date = (t: number) => (t ? new Date(t).toLocaleDateString('cs-CZ') : '');

const KIND_LABEL: Record<MergeItem['kind'], string> = { add: 'Přidáno ve větvi', del: 'Smazáno ve větvi', chg: 'Změněno ve větvi', move: 'Přesunuto ve větvi', conflict: 'Konflikt' };
const CONFLICT_LABEL = {
  both: 'Změněno v hlavní verzi i ve větvi',
  branchDeleted: 'Změněno nebo přesunuto v hlavní verzi, ve větvi smazáno',
  mainDeleted: 'Smazáno v hlavní verzi, ve větvi změněno',
} as const;
const CHOICE_LABEL: Record<Choice, string> = { accept: 'Přijmout', reject: 'Odmítnout', main: 'Hlavní verze', branch: 'Z větve', both: 'Obojí' };
const CHOICE_KEY: Record<Choice, string> = { accept: MERGE_KEYS.accept, reject: MERGE_KEYS.reject, main: MERGE_KEYS.reject, branch: MERGE_KEYS.accept, both: MERGE_KEYS.both };
const CHOICE_TITLE: Record<Choice, string> = {
  accept: 'Přijmout změnu z větve',
  reject: 'Odmítnout – ponechat hlavní verzi',
  main: 'Ponechat text hlavní verze',
  branch: 'Vzít text z větve',
  both: 'Ponechat obojí – text hlavní verze zůstane, verze z větve se uloží jako alternativa odstavce',
};
/** Said on the choice itself: „Obojí“ alone read as both texts in the script (#580). */
const BOTH_LABEL = 'Obojí (větev jako alternativa)';
/** „Obojí“ of a paragraph one version deleted, in words. */
const BOTH_TITLE = {
  branchDeleted: 'Ponechat odstavec hlavní verze (větev ho smazala)',
  mainDeleted: 'Nechat smazané, verzi z větve uložit jako alternativu (vrátíte ji z panelu Alternativy)',
} as const;

const CLIP = 200;
/** A sentence's end after a quoted text that has its own. */
const stop = (s: string) => (/[.!?…]“$/.test(s) ? s : `${s}.`);
const quoted = (t: string | undefined) => (t?.trim() ? `„${clipGraphemes(t, CLIP)}“` : '(prázdný řádek)');

/** What the script has after the merge with the choice (#580): the preview says it of every change. */
export function outcomeText(it: MergeItem, c: Choice): string {
  const how = outcomeOf(it, c);
  if (it.kind === 'move') return how === 'script' ? 'Ve scénáři bude na místě podle větve.' : 'Ve scénáři zůstane na místě podle hlavní verze.';
  const m = it.main;
  const v = it.branch;
  // Two long texts that differ only past the cut are shown whole; a type is named when it is what differs.
  const whole = !!m && !!v && m.text !== v.text && clipGraphemes(m.text, CLIP) === clipGraphemes(v.text, CLIP);
  const says = (b: Block) => {
    const text = b.text.trim() ? (whole ? `„${b.text}“` : quoted(b.text)) : b.type === 'image' ? 'obrázek bez popisku' : '(prázdný řádek)';
    return `${text}${m && v && m.type !== v.type ? ` (typ ${ELEMENT_LABELS[b.type]})` : ''}`;
  };
  const b = how === 'script' ? v : m;
  const out = [b ? stop(`Ve scénáři bude: ${says(b)}`) : 'Ve scénáři odstavec nebude.'];
  const alts = how === 'alt' ? altBlocks(it) : [];
  if (alts.length) out.push(stop(`Text z větve ve scénáři nebude, uloží se jako alternativa odstavce: ${it.parts ? alts.map((x) => quoted(x.text)).join(', ') : says(alts[0])}`));
  if ((it.kind === 'chg' || it.conflict === 'both') && m && v && !it.parts) {
    const rest = [
      (m.synopsis ?? '') !== (v.synopsis ?? '') && (findMarkers(v.synopsis ?? '').length ? 'synopse (obě verze, konflikt v seznamu Konflikty sloučení)' : 'synopse'),
      (m.color ?? '') !== (v.color ?? '') && 'barva',
      (m.dual ?? 0) !== (v.dual ?? 0) && 'dvojitý dialog',
      (m.img ? imageKey(m.img) : '') !== (v.img ? imageKey(v.img) : '') && 'obrázek',
    ].filter(Boolean);
    // „Obojí“ keeps the main version's text and place, the rest comes merged.
    const place = it.moved ? ['místo ve scénáři'] : [];
    const own = how === 'main' ? [...rest, ...place] : how === 'alt' ? place : [];
    const theirs = how === 'script' ? [...rest, ...place] : how === 'alt' ? rest : [];
    if (theirs.length) out.push(`Podle větve bude i: ${theirs.join(', ')}.`);
    if (own.length) out.push(`Podle hlavní verze bude i: ${own.join(', ')}.`);
  }
  if (it.parts && it.moved) out.push(`Místo ve scénáři bude podle ${how === 'script' ? 'větve' : 'hlavní verze'}.`);
  return out.join(' ');
}

/** „změny z větve ve scénáři: 2, jen jako alternativa: 1, ponechaná hlavní verze: 1“ */
const countsText = (n: Record<Outcome, number>, script = true): string =>
  [script && `změny z větve ve scénáři: ${n.script}`, n.alt && `jen jako alternativa: ${n.alt}`, n.main && `ponechaná hlavní verze: ${n.main}`].filter(Boolean).join(', ');

/** What a merge did, exactly (#580): merged only when something of the branch is in the project's own text or parts. */
function mergedText(name: string, plan: MergePlan, n: Record<Outcome, number>, archived: boolean, moved: string | null, orphans: boolean, left: readonly string[]): string {
  const head = !plan.items.length
    ? plan.other.length
      ? `Z větve „${name}“ jsou sloučené ostatní části projektu, text scénáře beze změny.`
      : left.length
        ? `Z větve „${name}“ se nic nesloučilo.`
        : `Ve větvi „${name}“ není nic nového ke sloučení.`
    : n.script
      ? `Větev „${name}“ je sloučená – ${countsText(n)}.`
      : `Do scénáře se z větve „${name}“ nic nedostalo – ${countsText(n, false)}.${plan.other.length ? ' Ostatní části projektu jsou sloučené.' : ''}`;
  return [
    head,
    n.alt ? `Text z větve najdete v panelu Alternativy${orphans ? ' (u smazaného odstavce v části Bez odstavce)' : ' u odstavce'}. Při dalším sloučení se nabídne znovu.` : '',
    left.length ? `Ostatní části větve se neslučovaly: ${left.join(', ')}.` : '',
    archived ? 'Větev je archivovaná.' : 'Větev se nearchivovala.',
    plan.otherConflicts ? `Konflikty v ostatních částech: ${plan.otherConflicts} – Soubor › Konflikty sloučení.` : '',
    n.script || n.alt ? `Zpět vrátí scénář${n.alt ? ' i alternativy' : ''}.` : '',
    moved ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

export class BranchView {
  readonly el: HTMLDialogElement;
  private body: HTMLElement;
  private status: HTMLElement;
  private preview: HTMLDialogElement;
  private plan: MergePlan | null = null;
  private choices = new Map<string, Choice>();
  /** What the preview merges: the branch's record id, its name, its link (for a branch not in the list). */
  private source: { project: Project; name: string; key?: string; base: Project; stale: StaleBase | null } | null = null;
  /** The other parts asked about (the base is older than the last merge) and whether the user wants them again (#580). */
  private ask: string[] = [];
  private again = false;
  private archive!: HTMLInputElement;
  /** The user set the archiving themselves: it no longer follows the choices. */
  private archiveSet = false;
  private totals!: HTMLElement;
  private busy = false;

  constructor(private host: BranchHost) {
    const d = h('dialog', 'branches-dialog');
    d.setAttribute('aria-labelledby', 'brn-title');
    const head = h('div', 'brn-head');
    const title = h('h2', '', 'Větve projektu');
    title.id = 'brn-title';
    const close = button('Zavřít', 'btn');
    close.addEventListener('click', () => d.close());
    head.append(title, close);
    this.status = h('p', 'brn-status');
    this.body = h('div', 'brn-body');
    const note = h(
      'p',
      'muted small brn-note',
      'Větev je samostatný projekt – kopie hlavní verze, ve které můžete zkoušet jiné znění. Sdílí se jako každý projekt (Sdílet). Změny větve do hlavní verze přenesete sloučením: scénář projdete po odstavcích, ostatní části projektu se sloučí samy.',
    );
    d.append(head, this.status, this.body, note);
    this.el = d;

    this.preview = h('dialog', 'merge-dialog');
    this.preview.setAttribute('aria-labelledby', 'mrg-title');
    this.preview.addEventListener('keydown', (e) => this.previewKey(e));
  }

  /** The summary of the merge's preview as last drawn. */
  private sumSaid = '';

  private say(text: string) {
    this.status.textContent = text;
    announce(text);
  }

  /** Soubor › Větve › Větve… */
  async open(): Promise<void> {
    if (!this.el.isConnected) document.body.append(this.el);
    this.say('');
    this.render();
    if (!this.el.open) openModal(this.el);
  }

  /** Redraws the dialog when it is open (the project changed). */
  refresh() {
    if (this.el.open) this.render();
  }

  private render() {
    const p = this.host.project();
    this.body.replaceChildren();
    const link = p.branch;
    if (link) {
      const sec = h('section', 'brn-this');
      sec.append(h('h3', '', `Tento projekt je větev „${link.name}“`));
      sec.append(h('p', 'muted small', `Hlavní verze: „${link.of || 'neznámá'}“ · větev vytvořena ${date(link.at)}`));
      const acts = h('div', 'brn-acts');
      const merge = button('Sloučit do hlavní verze…', 'btn primary');
      merge.addEventListener('click', () => void this.mergeIntoMain());
      const main = button('Otevřít hlavní verzi');
      main.addEventListener('click', () => void this.openMain());
      acts.append(merge, main);
      sec.append(acts);
      this.body.append(sec);
    }
    const tools = h('div', 'brn-acts');
    const make = button('Vytvořit větev…', link ? 'btn' : 'btn primary');
    make.addEventListener('click', () => void this.create());
    const pick = button('Vybrat soubor větve a sloučit…');
    pick.addEventListener('click', () => void this.mergeRecord(null));
    tools.append(make, pick);
    this.body.append(tools);
    const list = branchList(p);
    if (!list.length) {
      this.body.append(h('p', 'muted', link ? 'Z této větve zatím nevznikla žádná další větev.' : 'Projekt zatím nemá žádnou větev.'));
      return;
    }
    const ul = h('ul', 'brn-list');
    ul.setAttribute('aria-label', 'Větve projektu');
    for (const r of list) ul.append(this.row(r));
    this.body.append(ul);
  }

  private row(r: BranchRecord): HTMLLIElement {
    const li = h('li', `brn-item ${r.state}`);
    const info = h('div', 'brn-info');
    info.append(h('strong', '', r.name || 'Větev'));
    const facts = [`${BRANCH_STATE_LABELS[r.state]}`, `vytvořena ${date(r.at)}`, r.m ? `naposledy sloučena ${date(r.m)}` : ''].filter(Boolean).join(' · ');
    info.append(h('span', 'muted small', facts));
    const acts = h('div', 'brn-acts');
    const open = button('Otevřít');
    open.setAttribute('aria-label', `Otevřít větev ${r.name}`);
    open.addEventListener('click', () => void this.openRecord(r));
    const merge = button('Sloučit…');
    merge.setAttribute('aria-label', `Sloučit větev ${r.name} do tohoto projektu`);
    merge.addEventListener('click', () => void this.mergeRecord(r));
    const next: BranchState = r.state === 'active' ? 'archived' : 'active';
    const arch = button(next === 'archived' ? 'Archivovat' : 'Vrátit z archivu');
    arch.setAttribute('aria-label', `${next === 'archived' ? 'Archivovat' : 'Vrátit z archivu'} větev ${r.name}`);
    arch.addEventListener('click', () => this.setState(r.id, next));
    acts.append(open, merge, arch);
    li.append(info, acts);
    return li;
  }

  // ------------------------------------------------------------------ actions

  /** „Vytvořit větev…“: the record in this project, the branch as a new project beside it; the window shows the branch. */
  async create(): Promise<void> {
    if (this.busy || this.host.refused()) return;
    if (this.host.guest()) return this.tell('Větev sdíleného projektu kolegy tu vytvořit nejde – nejdřív si ho uložte jako vlastní (Soubor › Uložit jako).');
    const near = this.host.locKey();
    if (!near) return this.tell('Nejdřív projekt uložte (Soubor › Uložit jako) – větev vznikne vedle něj.');
    const still = sameProjectStill();
    const name = await this.host.prompt('Vytvořit větev', 'Název větve (např. Varianta konce)', '', 'Vytvořit');
    if (name === null) return;
    const clean = cleanBranchName(name);
    if (!clean) return this.tell('Zadejte název větve.');
    // Read-only or another project meanwhile (#575); loaded again it is the same one, made of the version shown now (#767).
    if (!still()) return this.tell(OTHER_PROJECT);
    if (this.busy) return;
    if (this.host.refused()) return this.tell(NOW_READONLY);
    this.busy = true;
    try {
      const p = this.host.project();
      const added = addBranchRecord(p, clean);
      if ('error' in added) return this.tell(added.error);
      const rec = added.record;
      this.host.changed(); // the record is the project's own change right away
      const branch = await makeBranch(p, rec, this.host.name());
      const now = this.host.project();
      if (!still()) return this.tell('Projekt se mezitím zavřel – větev nevznikla.');
      if ('error' in branch) {
        const i = now.branches?.findIndex((x) => x.id === rec.id) ?? -1;
        if (i >= 0) now.branches!.splice(i, 1);
        this.host.changed();
        return this.tell(branch.error);
      }
      // A collaborator's change (or a newer version loaded) meanwhile may have replaced the list: the record again.
      if (!findBranch(now, rec.id)) (now.branches ??= []).push(rec);
      this.host.changed(); // the record goes to the main version's file (and to collaborators) before the window switches
      await rememberPlaces(rec.id, { main: near });
      this.el.close();
      const r = await this.host.openAsNew(branch, branchFileName(this.host.name(), clean), near);
      if (!r) return; // the user kept the main version open: the record stays (the branch can be made again)
      if ('error' in r) return this.host.say(`Větev „${clean}“ je otevřená, ale zatím neuložená: ${r.error} Uložte ji přes Soubor › Uložit jako.`, true);
      await rememberPlaces(rec.id, { branch: r.key });
      this.host.say(`Větev „${clean}“ je vytvořená a otevřená. Do hlavní verze ji vrátíte přes Soubor › Větve › Sloučit do hlavní verze…`);
    } finally {
      this.busy = false;
    }
  }

  /** Taken when the user begins: whether what is chosen, answered and previewed still holds for the open project (#775). */
  private holds = () => holdsHere((t) => this.tell(t), () => this.host.refused());
  /** … of the preview shown. */
  private here: () => boolean = () => true;

  private tell(text: string) {
    if (this.el.open) this.say(text);
    else this.host.say(text);
  }

  private setState(id: string, state: BranchState) {
    if (this.host.refused()) return;
    const step = setBranchState(this.host.project(), id, state);
    if (!step) return;
    this.host.recordSide(this.side(step));
    this.host.changed();
    this.render();
    const r = findBranch(this.host.project(), id);
    this.say(`Větev „${r?.name ?? ''}“ je ${state === 'active' ? 'zpět mezi aktivními' : 'archivovaná'}.`);
  }

  private side(step: BranchStep, alt?: ReturnType<typeof diffAlts>): StepSideLike {
    const run = (dir: 'undo' | 'redo') => {
      const p = this.host.project();
      if (alt) applyAltStep(p, alt, dir);
      applyBranchStep(p, step, dir);
      this.host.changed();
      this.refresh();
    };
    return { undo: () => run('undo'), redo: () => run('redo') };
  }

  private async openRecord(r: BranchRecord) {
    const { branch } = await branchPlaces(r.id);
    if (!branch) return this.say(`Kde je soubor větve „${r.name}“, se v tomto zařízení neví. Otevřete ho přes Soubor › Otevřít…`);
    this.el.close();
    await this.host.openKey(branch);
  }

  private async openMain() {
    const link = this.host.project().branch;
    if (!link) return;
    const { main } = await branchPlaces(link.id);
    if (!main) return this.say(`Kde je hlavní verze „${link.of}“, se v tomto zařízení neví. Otevřete ji přes Soubor › Otevřít…`);
    this.el.close();
    await this.host.openKey(main);
  }

  /** In a branch: the main version opened in this window, then the preview of this branch's merge. */
  async mergeIntoMain(): Promise<void> {
    if (this.busy) return;
    const p = this.host.project();
    const link = p.branch;
    if (!link) return this.tell('Tento projekt není větev – větve sloučíte z hlavní verze (Soubor › Větve › Větve…).');
    const { main } = await branchPlaces(link.id);
    if (!main) return this.tell(`Kde je hlavní verze „${link.of}“, se v tomto zařízení neví. Otevřete ji (Soubor › Otevřít…) a větev slučte tam: Soubor › Větve › Větve… › Vybrat soubor větve a sloučit…`);
    // As a file of it reads (the base moved after the merge compares the file with it).
    const branch = normalizeProject(JSON.parse(JSON.stringify(p)));
    const key = this.host.locKey() ?? undefined;
    if (this.el.open) this.el.close();
    if (!(await this.host.openKey(main))) return;
    const here = this.holds(); // the main version opened now
    const now = this.host.project();
    if (!findBranch(now, link.id) && !(await this.host.confirm(`Otevřený projekt „${this.host.name()}“ nezná větev „${link.name}“. Sloučit ji do něj i tak?`, 'Sloučit'))) return;
    await this.startPreview(branch, here, key);
  }

  /** In the main version: a branch of the list (null = a file picked by hand) read and its merge previewed. */
  async mergeRecord(r: BranchRecord | null): Promise<void> {
    if (this.busy || this.host.refused()) return;
    const here = this.holds();
    let content: string;
    let key: string | undefined;
    try {
      const place = r ? (await branchPlaces(r.id)).branch : undefined;
      if (place) {
        content = await this.host.readKey(place);
        key = place;
      } else {
        if (r) this.say(`Kde je soubor větve „${r.name}“, se v tomto zařízení neví – vyberte ho.`);
        const f = await this.host.pickFile();
        if (!f) return;
        content = f.content;
        key = f.key;
      }
    } catch (e) {
      return this.say(`Soubor větve se nepodařilo přečíst: ${errText(e)} Vyberte ho ručně (Vybrat soubor větve a sloučit…).`);
    }
    if (!here()) return; // (the questions below are about the open project)
    let branch: Project;
    try {
      branch = normalizeProject(JSON.parse(content));
    } catch (e) {
      return this.say(damagedFileText(e) ?? 'Vybraný soubor není projekt EZDraftu.');
    }
    if (!branch.branch) return this.say('Vybraný projekt není větev – chybí mu odkaz na hlavní verzi a stav, ze kterého vznikl, takže ho sloučit nejde. Porovnat ho můžete jako verzi (Soubor › Verze projektu › Importovat verzi ze souboru).');
    if (r && branch.branch.id !== r.id && !(await this.host.confirm(`Vybraný soubor je větev „${branch.branch.name}“, ne „${r.name}“. Sloučit ji i tak?`, 'Sloučit'))) return;
    if (!r && !findBranch(this.host.project(), branch.branch.id) && !(await this.host.confirm(`Větev „${branch.branch.name}“ (z projektu „${branch.branch.of}“) tento projekt nezná. Sloučit ji do něj i tak?`, 'Sloučit'))) return;
    await this.startPreview(branch, here, key);
  }

  // ------------------------------------------------------------------ the preview

  /** `here` = whether what was chosen still holds for the open project (#775). */
  private async startPreview(branch: Project, here: () => boolean, key?: string): Promise<void> {
    if (!here()) return;
    const link = branch.branch!;
    const main = this.host.project();
    // The base: the branch as last merged while the main version still has that merge (#358).
    const base = await branchBase(await mergeBaseFor(link, findBranch(main, link.id)), [main, branch]);
    if (!base) return this.tell('Větev nemá uložený stav, ze kterého vznikla (soubor je poškozený nebo z jiné aplikace) – sloučit ji nejde.');
    const stale = await staleBase(link, findBranch(main, link.id));
    if (!here()) return;
    let made: AgainPlan;
    try {
      made = planAgain(base, main, branch, link.name, stale, false, { by: this.host.author() });
    } catch (e) {
      if (e instanceof NewerVersion) return this.tell('Větev nebo tento projekt uložila novější verze EZDraftu – sloučíte je po aktualizaci.');
      return this.tell(`Sloučení se nepodařilo připravit: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Asked for twice (a double click while the file was being read): the preview shown stays.
    if (this.preview.open) return;
    if (key) void rememberPlaces(link.id, { branch: key, ...(this.host.locKey() ? { main: this.host.locKey()! } : {}) });
    this.here = here;
    this.source = { project: branch, name: link.name, key, base, stale };
    this.plan = made.plan;
    this.ask = made.ask;
    this.again = false;
    this.sumSaid = '';
    this.choices = new Map();
    this.archiveSet = false;
    if (this.el.open) this.el.close();
    this.drawPreview();
    if (!this.preview.isConnected) document.body.append(this.preview);
    if (!this.preview.open) openModal(this.preview);
    this.focusFirst();
  }

  private focusFirst() {
    (this.preview.querySelector<HTMLElement>('.mrg-item') ?? this.preview.querySelector<HTMLElement>('.mrg-merge'))?.focus();
  }

  private drawPreview() {
    const plan = this.plan!;
    const d = this.preview;
    d.replaceChildren();
    const head = h('div', 'brn-head');
    const title = h('h2', '', `Sloučit větev „${plan.name}“`);
    title.id = 'mrg-title';
    head.append(title);
    d.append(head);
    const sum = h('p', 'mrg-summary');
    sum.textContent = `Scénář: ${itemsSummary(plan.items)}.`;
    // Drawn anew after every choice: what the choice changed is said (#598), never the opening state.
    if (this.sumSaid && this.sumSaid !== sum.textContent) announce(sum.textContent);
    this.sumSaid = sum.textContent;
    d.append(sum);
    // The other parts: merged as they are – and how they go back (Q1 B of the owner, 2026-12-22).
    const other = h('p', 'mrg-other');
    other.textContent = plan.other.length
      ? `Ostatní části změněné ve větvi se sloučí samy: ${plan.other.join(', ')}.${plan.otherConflicts ? ` Konflikty v nich (${plan.otherConflicts}) najdete v seznamu Konflikty sloučení.` : ''} Zpět vrátí jen scénář a jeho alternativy – ostatní části vrátíte obnovením verze „Před sloučením větve“ (Soubor › Verze projektu).`
      : this.ask.length
        ? 'Ostatní části projektu se teď neslučují. Sloučení scénáře vrátíte jedním krokem Zpět.'
        : 'Ostatní části projektu (Bible, Beat Board, plán, rozpočet …) se ve větvi nezměnily. Sloučení scénáře vrátíte jedním krokem Zpět.';
    if (this.source?.project.chat?.length && JSON.stringify(this.source.project.chat) !== JSON.stringify(this.source.base.chat ?? [])) other.append(' Chat větve se neslučuje, zůstává ve větvi.');
    d.append(other);
    sum.id = 'mrg-sum';
    other.id = 'mrg-other-text';
    describeDialog(d, [sum, other]); // the focus goes past them, to the first scene or to „Sloučit“
    if (this.ask.length) {
      const again = h('label', 'mrg-again');
      const box = h('input');
      box.type = 'checkbox';
      box.checked = this.again;
      box.addEventListener('change', () => this.setAgain(box.checked));
      again.append(box, ` Sloučit znovu i ostatní části: ${this.ask.join(', ')}. Dřívější sloučení větve už je do projektu přineslo nebo mohlo přinést, takže by se mohlo vrátit i to, co jste od té doby v hlavní verzi smazali nebo změnili.`);
      d.append(again);
    }
    const bulk = h('div', 'brn-acts');
    const all = button('Přijmout vše');
    all.title = 'Přijmout všechny změny; konflikty: obojí (verze z větve jako alternativa)';
    all.addEventListener('click', () => this.setAll(true));
    const none = button('Odmítnout vše');
    none.title = 'Odmítnout všechny změny; konflikty: hlavní verze';
    none.addEventListener('click', () => this.setAll(false));
    bulk.append(all, none);
    if (plan.items.length) d.append(bulk);
    const list = h('ul', 'mrg-list');
    list.setAttribute('aria-label', 'Změny scénáře z větve');
    let scene: string | null = null;
    plan.items.slice(0, SHOW_MAX).forEach((it) => {
      if (it.scene !== scene) {
        scene = it.scene;
        list.append(h('li', 'mrg-scene', scene || 'Před první scénou'));
      }
      list.append(this.item(it));
    });
    if (!plan.items.length) list.append(h('li', 'muted', 'Ve scénáři větve není nová změna textu, kterou by šlo sloučit.'));
    d.append(list);
    if (plan.items.length > SHOW_MAX) d.append(h('p', 'muted small', `Zobrazeno ${SHOW_MAX} z ${plan.items.length} změn – ostatní se sloučí podle tlačítek Přijmout vše / Odmítnout vše (výchozí: přijmout, u konfliktů obojí – větev jako alternativa).`));
    const foot = h('div', 'mrg-foot');
    const lab = h('label', 'mrg-archive');
    this.archive = h('input');
    this.archive.type = 'checkbox';
    this.archive.addEventListener('change', () => (this.archiveSet = true));
    this.totals = h('p', 'mrg-totals');
    this.totals.setAttribute('role', 'status');
    lab.append(this.archive, ' Po sloučení větev archivovat');
    const cancel = button('Zrušit');
    cancel.addEventListener('click', () => d.close());
    const merge = button('Sloučit', 'btn primary mrg-merge');
    merge.title = `Sloučit vybrané změny do hlavní verze (${MERGE_KEYS.merge})`;
    merge.setAttribute('aria-keyshortcuts', 'Control+Enter');
    merge.addEventListener('click', () => void this.apply());
    foot.append(lab, cancel, merge);
    d.append(this.totals, foot, h('p', 'muted small', `Klávesy: ↑ ↓ mezi změnami, ${MERGE_KEYS.accept} přijmout / z větve, ${MERGE_KEYS.reject} odmítnout / hlavní verze, ${MERGE_KEYS.both} obojí, ${MERGE_KEYS.merge} sloučit, Esc zavřít.`));
    this.showTotals();
  }

  /** How many changes end in the script, only as an alternate, or not at all – with the choices as they are. */
  private counts(): Record<Outcome, number> {
    const n: Record<Outcome, number> = { script: 0, alt: 0, main: 0 };
    const used = usedChoices(this.plan!, this.choices);
    for (const it of this.plan!.items) n[outcomeOf(it, used.get(it.key)!)]++;
    return n;
  }

  /** The other parts of the branch are not merged now (the user was asked). */
  private leftOut(): boolean {
    return this.ask.length > 0 && !this.again;
  }

  /** Something of the branch's script (when it changed; else of its other parts) is taken and none of its chosen text ends only as an alternate. */
  private whole(): boolean {
    const n = this.counts();
    // Parts of the branch left out are still to be merged.
    if (this.leftOut()) return false;
    return !n.alt && (this.plan!.items.length ? n.script > 0 : this.plan!.other.length > 0);
  }

  /**
   * The sum of the choices, and the archiving that follows it (#580, D-202): offered only when the branch's text
   * chosen is in the script – not when some of it would be only an alternate, or nothing of the branch is taken.
   */
  private showTotals() {
    const plan = this.plan!;
    const n = this.counts();
    const whole = this.whole();
    if (!this.archiveSet) this.archive.checked = whole;
    const why = whole ? '' : this.leftOut() && !n.alt && n.script ? ' Ostatní části větve se neslučují, proto se větev nearchivuje, dokud archivaci nezaškrtnete.' : n.alt ? ' Část textu větve ve scénáři nebude, proto se větev nearchivuje, dokud archivaci nezaškrtnete.' : ' Do scénáře se z větve nic nepřevezme, proto se nearchivuje, dokud archivaci nezaškrtnete.';
    this.totals.textContent = `${plan.items.length ? `Po sloučení: ${countsText(n)}.` : ''}${this.archive.checked ? '' : why}`.trim();
  }

  private item(it: MergeItem): HTMLLIElement {
    const li = h('li', `mrg-item ver-change ${it.kind === 'conflict' ? 'conflict' : it.kind}`);
    li.tabIndex = -1;
    li.dataset.key = it.key;
    const b = it.branch ?? it.main;
    const type = b ? (ELEMENT_LABELS[b.type] ?? b.type) : '';
    const tag = it.kind === 'conflict' ? `${KIND_LABEL.conflict}: ${CONFLICT_LABEL[it.conflict!]}` : KIND_LABEL[it.kind];
    li.append(h('span', 'ver-tag', `${tag} · ${type}${it.group ? ' · část rozděleného / spojeného odstavce' : it.parts ? ' · rozdělený / spojený odstavec' : ''}`));
    if (it.group) li.title = 'Část rozděleného nebo spojeného odstavce – volba platí pro všechny jeho části.';
    const text = (cls: string, label: string, t: string | undefined) => {
      const row = h('span', `ver-text ${cls}`);
      if (label) row.append(h('span', 'mrg-label', label));
      row.append(t === undefined ? h('em', 'muted', '(smazáno)') : t || '(prázdný řádek)');
      return row;
    };
    if (it.kind === 'chg' && it.main && it.branch) {
      const row = h('span', 'ver-text');
      for (const w of wordDiff(it.main.text, it.branch.text)) {
        if (w.k === 'same') row.append(w.t);
        else {
          const m = h(w.k === 'ins' ? 'ins' : 'del');
          m.append(h('span', 'ver-sr', w.k === 'ins' ? ' [přidáno: ' : ' [smazáno: '), w.t, h('span', 'ver-sr', '] '));
          row.append(m);
        }
      }
      if (it.main.type !== it.branch.type) row.append(h('span', 'muted', ` · typ: ${ELEMENT_LABELS[it.main.type]} → ${ELEMENT_LABELS[it.branch.type]}`));
      li.append(row);
    } else if (it.kind === 'conflict') {
      li.append(text('', 'Hlavní verze: ', it.main?.text), text('', 'Větev: ', it.branch?.text));
    } else li.append(text('', '', (it.kind === 'del' ? it.main : it.branch)?.text));
    const group = h('fieldset', 'mrg-choice');
    // Never a text of one version here: it read as the choice made (#580).
    group.append(h('legend', 'ver-sr', `Co použít – ${tag}`));
    const cur = usedChoices(this.plan!, this.choices).get(it.key) ?? defaultChoice(it);
    const out = h('p', 'mrg-out', outcomeText(it, cur));
    out.id = `mrg-out-${it.key}`;
    for (const c of choicesOf(it)) {
      const lab = h('label', 'mrg-opt');
      const r = h('input');
      r.type = 'radio';
      r.name = `mrg-${it.key}`;
      r.value = c;
      r.checked = c === cur;
      r.setAttribute('aria-describedby', out.id);
      r.addEventListener('change', () => this.choose(it.key, c));
      lab.title = `${c === 'both' && it.conflict && it.conflict !== 'both' ? BOTH_TITLE[it.conflict] : CHOICE_TITLE[c]} (${CHOICE_KEY[c]})`;
      lab.append(r, ` ${c === 'both' && it.conflict !== 'branchDeleted' ? BOTH_LABEL : CHOICE_LABEL[c]}`);
      group.append(lab);
    }
    li.append(group, out);
    return li;
  }

  private choose(key: string, c: Choice) {
    // The changes of one split / joined paragraph go together (else text twice or lost).
    const it = this.plan?.items.find((x) => x.key === key);
    // While a merge runs, it is as the preview was when it began.
    if (it && !this.busy) {
      this.choices.set(key, c);
      for (const x of this.plan!.items) if (it.group && x.group === it.group) this.choices.set(x.key, c);
    }
    this.showChoices(it?.group ? undefined : key);
  }

  /** The choices as the merge uses them, drawn (`only` = of one change). */
  private showChoices(only?: string) {
    if (!this.plan) return;
    const used = usedChoices(this.plan, this.choices);
    for (const it of this.plan.items.slice(0, SHOW_MAX)) {
      if (only !== undefined && it.key !== only) continue;
      const c = used.get(it.key)!;
      const k = it.key;
      const li = this.preview.querySelector<HTMLElement>(`.mrg-item[data-key="${CSS.escape(k)}"]`);
      li?.querySelectorAll<HTMLInputElement>('input[type=radio]').forEach((r) => (r.checked = r.value === c));
      const out = li?.querySelector<HTMLElement>('.mrg-out');
      if (out) out.textContent = outcomeText(it, c);
    }
    this.showTotals();
  }

  private setAll(accept: boolean) {
    if (!this.plan || this.busy) return;
    for (const it of this.plan.items) this.choices.set(it.key, it.kind === 'conflict' ? (accept ? 'both' : 'main') : accept ? 'accept' : 'reject');
    this.showChoices();
  }

  private previewKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      // A key held down never confirms the preview prepared again (#580).
      if (!e.repeat) void this.apply();
      return;
    }
    const li = (e.target as HTMLElement | null)?.closest<HTMLElement>('.mrg-item');
    if (!li || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const all = [...this.preview.querySelectorAll<HTMLElement>('.mrg-item')];
      const next = all[all.indexOf(li) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        e.preventDefault();
        next.focus();
      }
      return;
    }
    const it = this.plan?.items.find((x) => x.key === li.dataset.key);
    if (!it) return;
    const k = e.key.toUpperCase();
    const c: Choice | null =
      k === MERGE_KEYS.accept ? (it.kind === 'conflict' ? 'branch' : 'accept') : k === MERGE_KEYS.reject ? (it.kind === 'conflict' ? 'main' : 'reject') : k === MERGE_KEYS.both && it.kind === 'conflict' ? 'both' : null;
    if (!c) return;
    e.preventDefault();
    this.choose(it.key, c);
  }

  /**
   * The branch file's base moved to `as` – the branch as merged (`at` = the merge, the main version's record has it).
   * Never over a file changed since it was read; why it stayed (said to the user), or null = moved.
   */
  private async moveBase(src: NonNullable<BranchView['source']>, at: number, as: Project): Promise<string | null> {
    const stays = (why: string) => `Sloučení proběhlo, ale ${why} – příští sloučení této větve proto nabídne znovu i změny scénáře sloučené teď a na ostatní části se zeptá, pokud by hlavní verzi měnily.`;
    if (!src.key) return stays('místo souboru větve se v tomto zařízení neví, takže si větev nemohla zapamatovat, co je sloučené');
    if (sameFile(src.key, this.host.locKey())) return stays('soubor větve je otevřený v tomto okně');
    // Open in another window (#507): that window would save its own link over the moved base unseen.
    if (await this.host.openElsewhere?.(src.key).catch(() => null)) return stays('soubor větve je otevřený v jiném okně, a tak se nepřepsal');
    const next = await nextBase(as);
    if (next === null) return stays('větev je na zapamatování sloučeného stavu příliš velká');
    let r: 'written' | 'changed' | 'left' | 'raced';
    try {
      r = await this.host.rewriteKey(src.key, (c) => withMovedBase(c, src.project, next, at));
    } catch (e) {
      return stays(`soubor větve se nepodařilo uložit (${inBrackets(errText(e))})`);
    }
    if (r === 'written' || r === 'raced') {
      // The base of the merge before (the file's until now) stays on this device: when this merge is undone in
      // the main version, the next merge starts from it (#507).
      const old = src.project.branch!;
      if (old.mt !== undefined) await keepMergedBase(old.id, old.mt, old.base);
    }
    if (r === 'written') return null;
    if (r === 'raced') return 'Sloučení proběhlo. Do souboru větve na Disku ale ve stejnou chvíli zapisovalo i jiné zařízení. Větev teď otevřete, ať EZDraft jeho změny doplní, a zkontrolujte je (předchozí verze souboru najdete v historii verzí na Google Disku).';
    return stays(
      r === 'changed'
        ? 'soubor větve se mezitím měnil (nebo je otevřený v jiném okně), a tak se nepřepsal'
        : 'soubor větve není ten sloučený (změny větve ještě nejsou uložené na Disku, nebo ji uložila novější verze aplikace), a tak se nepřepsal',
    );
  }

  /** The preview of a plan made again: the choices and the archiving set by hand stay. */
  private redraw() {
    this.choices = keptChoices(this.plan!, this.choices);
    const archive = this.archive.checked;
    this.drawPreview();
    if (this.archiveSet) {
      this.archive.checked = archive;
      this.showTotals();
    }
  }

  /** The other parts merged again from the older base, or left out: the plan made for it. */
  private setAgain(on: boolean) {
    const src = this.source;
    if (!src || !this.plan || this.busy) {
      // The merge is running: the box shows what it uses.
      const box = this.preview.querySelector<HTMLInputElement>('.mrg-again input');
      if (box) box.checked = this.again;
      return;
    }
    this.again = on;
    this.plan = planAgain(src.base, this.plan.main, src.project, src.name, src.stale, on, { by: this.host.author() }).plan;
    this.redraw();
    this.preview.querySelector<HTMLInputElement>('.mrg-again input')?.focus();
  }

  /** A collaborator changed the project since the preview was made: the preview again (the choices made stay). */
  private async replan(): Promise<void> {
    const src = this.source!;
    const base = await branchBase(await mergeBaseFor(src.project.branch!, findBranch(this.host.project(), src.project.branch!.id)), [this.host.project(), src.project]);
    if (!base) {
      this.host.say('Větev nemá uložený stav, ze kterého vznikla – sloučit ji nejde.');
      return;
    }
    const stale = await staleBase(src.project.branch!, findBranch(this.host.project(), src.project.branch!.id));
    try {
      let made = planAgain(base, this.host.project(), src.project, src.name, stale, this.again, { by: this.host.author() });
      // Another part to ask about since: the tick was not for it.
      if (this.again && made.ask.some((x) => !this.ask.includes(x))) {
        this.again = false;
        made = planAgain(base, this.host.project(), src.project, src.name, stale, false, { by: this.host.author() });
      }
      this.plan = made.plan;
      this.ask = made.ask;
      src.base = base;
      src.stale = stale;
    } catch (e) {
      this.host.say(`Sloučení se nepodařilo připravit: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    this.redraw();
    // The keys of the preview (Ctrl+Enter, P / O / B) work on: the focus went with the old content.
    this.focusFirst();
    this.host.say('Projekt se mezitím změnil – náhled sloučení je znovu připravený, zkontrolujte ho.');
  }

  /** „Sloučit“: a version before, the merge applied (the script one step of Zpět / Znovu), the branch archived. */
  private async apply(): Promise<void> {
    const plan = this.plan;
    const src = this.source;
    if (!plan || !src || this.busy || this.host.refused()) return;
    if (!this.here()) return;
    this.busy = true;
    try {
      if (!sameContent(this.host.project(), plan.main)) return await this.replan();
      // A longer text would be cut as an alternate – never silently (#580).
      const used = usedChoices(plan, this.choices);
      const long = plan.items.find((it) => outcomeOf(it, used.get(it.key)!) === 'alt' && altBlocks(it).some(tooLong));
      if (long) return this.host.say(`Odstavec „${clipGraphemes(long.branch!.text, 40)}“ z větve je delší než ${ALT_TEXT_MAX.toLocaleString('cs')} znaků, jako alternativa by se zkrátil. Zvolte u něj „Z větve“ nebo „Hlavní verze“ – sloučení neproběhlo.`);
      const name = `Před sloučením větve „${clipGraphemes(src.name, 50)}“`;
      const versionKept = await this.host.keepVersion(name);
      if (!versionKept && !(await this.host.confirm('Verzi projektu před sloučením se nepodařilo uložit (úložiště je plné nebo nedostupné). Ostatní části projektu by pak nešlo vrátit. Sloučit i tak?', 'Sloučit'))) return;
      if (plan.report.deviceOnly.length) {
        try {
          await this.host.keepImages(plan.report);
        } catch {
          return this.host.say('Druhé verze obrázků z větve se nepodařilo uložit v zařízení (úložiště je plné) – sloučení neproběhlo.');
        }
      }
      // Closed meanwhile („Zrušit“, Esc): no merge.
      if (!this.preview.open) return;
      // Checked again after the waits above; from here on, nothing waits until the merge is applied.
      if (!this.here()) return;
      if (!sameContent(this.host.project(), plan.main)) return await this.replan();
      const before = this.host.project();
      const merged = applyMerge(plan, this.choices);
      const link = src.project.branch!;
      const at = Date.now();
      // The base moves to the branch only by a merge that took its chosen text into the script: else the next merge
      // would offer nothing and archive the branch (#580). Its other parts are merged by every merge: they move.
      const whole = this.whole();
      const moves = whole || plan.other.length > 0;
      const step: BranchStep = recordMergedBranch(merged, link, this.archive.checked, at, whole, moves) ?? { id: link.id };
      // The record's step is taken against the main version before the merge.
      const prev = before.branches?.find((x) => x.id === link.id);
      step.before = prev ? JSON.stringify(prev) : undefined;
      // The record not changed (not archived, no merge time): Znovu must not take it for a new one.
      if (step.after === undefined) step.after = step.before;
      const alt = diffAlts(altEntries(before), altEntries(merged)) ?? undefined;
      let failed = false;
      try {
        const why = this.host.applyMerged(merged, this.side(step, alt));
        if (why) return this.host.say(why);
      } catch (e) {
        // Part of it may be in the project: told below, the branch's record back as it was.
        console.error(e);
        failed = true;
      }
      // The project as it is now, not what was sent to it: every chosen text must be there (#580).
      const missing = notMerged(plan, this.choices, merged, this.host.project());
      const n = this.counts();
      const orphans = plan.items.some((it) => it.conflict === 'mainDeleted' && outcomeOf(it, used.get(it.key)!) === 'alt');
      const left = this.leftOut() ? this.ask : [];
      const archived = (findBranch(this.host.project(), link.id)?.state ?? 'active') !== 'active';
      this.preview.close();
      this.plan = null;
      this.source = null;
      if (failed || missing.length) {
        // The branch stays as it was: not merged, not archived, its base not moved (Zpět / Znovu keep it so too).
        applyBranchStep(this.host.project(), step, 'undo');
        step.after = step.before;
        this.host.changed();
        // What came of the other parts stays in the project: the next merge asks about them.
        if (plan.other.length) await rememberMergedParts(link.id, at);
        this.host.say(
          `Sloučení větve „${src.name}“ se nepovedlo celé${missing.length ? `: ${missing.length} z ${plan.items.length} změn není v projektu tak, jak ukazoval náhled (${quoted((missing[0].branch ?? missing[0].main)?.text)})` : ''}. Větev se neoznačila jako sloučená. Vraťte scénář (Zpět)${versionKept ? ` nebo obnovte verzi „${name}“` : ''} a slučte ji znovu.`,
        );
        return;
      }
      // Only now, the merge done: the branch's base moves to the branch as merged (the next merge offers
      // only what changed since).
      // Zpět gives the record back, the other parts stay merged: the next merge knows it (#580).
      if (plan.other.length) await rememberMergedParts(link.id, at);
      const moved = moves ? await this.moveBase(src, at, whole ? src.project : partBase(src.base, src.project, plan.items)) : null;
      this.host.say(mergedText(src.name, plan, n, archived, moved, orphans, left));
    } finally {
      this.busy = false;
    }
  }
}
