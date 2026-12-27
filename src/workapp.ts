/**
 * Assignments, statuses and tasks in the app (#348, D-174): the wiring between the project, the editor's
 * history, the Beat Board, the scene panel, the dialog „Úkoly a stavy“ and the Hub's memory of the script's
 * status. main.ts gives what it owns (the project, the editor's history, refresh); everything else is here.
 */
import { holdsHere } from './askdelete';
import type { LostEdit } from './goneedit';
import { showContextMenu, type MenuItem } from './contextmenu';
import type { StepSide } from './editor';
import { NO_CLOUD } from './cloud/nocloud';
import { authorSlot, getAuthor, giveAuthor } from './identity';
import { getSetting, setSetting } from './settings';
import { personSlot } from './accountkeys';
import { statusKey, withHubStatus } from './hubstatus';
import type { Project } from './types';
import type { SceneInfo } from './scenes';
import { addSuggestedStatuses, applyWorkStep, editWork, isMine, knownPeople, passesStatus, personOf, pickStatus, sceneMark, scriptMark, setWorkMark, statusName, statusOf, SUGGESTED_STATUSES, workOf, type StatusChoice } from './work';
import { sceneKey, WORK_STATUSES_MAX, type ProjectWork, type WorkPerson, type WorkRef } from './workdata';
import { assignItems, markChips, markWords, statusItems, type WorkUi } from './workmenus';
import { WorkView } from './workview';

export interface WorkAppHost {
  /** This build has no cloud (#668). */
  noCloud?: boolean;
  project(): Project;
  scenes(): SceneInfo[];
  /** Why nothing may be changed now (read-only project), else null. */
  readOnly(): string | null;
  /** The account's uid when signed in. */
  uid(): string | null;
  /** People connected to the shared project now. */
  peers(): WorkPerson[];
  /** Records a step of the editor's Zpět / Znovu that changes only data outside the script. */
  recordSide(side: StepSide): void;
  undo(): void;
  redo(): void;
  /** The project's data changed: saved, sent, redrawn (the Beat Board, the scene panel). */
  changed(): void;
  notice(text: string): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
  prompt(title: string, label: string, value: string, ok: string): Promise<string | null>;
  /** Where the project is (for the Hub's memory of its status); null = not saved anywhere yet. */
  locKey(): string | null;
  /** A colleague's shared project open now (it has no `share` of its own): its id – the guest's card (#566). */
  sharedPid?(): string | null;
  openScene(id: string): void;
  openCard(id: string): void;
}

export const STATUSES_FULL = `Stavů je nejvíc, kolik projekt unese (${WORK_STATUSES_MAX}) – nejdřív nějaký smažte.`;
export const SUGGESTED_HAD = 'Projekt už stavy má (mezitím je přidal kolega) – vyberte stav v nabídce Stav.';
export const UNDO_SKIPPED = 'Tuto změnu mezitím upravil kolega – zůstala beze změny.';

export class WorkApp {
  readonly ui: WorkUi;
  readonly view: WorkView;

  constructor(private host: WorkAppHost) {
    let who = ''; // whose name was asked for
    this.ui = {
      work: () => workOf(host.project()),
      me: () => this.me(),
      people: () => knownPeople(host.project(), this.me(), [host.peers()]),
      askName: async (title) => {
        who = authorSlot();
        const here = holdsHere((t) => host.notice(t)); // (read-only is said by `edit`)
        const name = await host.prompt(title, 'Jméno', '', 'Použít');
        return name && here() ? name : null;
      },
      setMyName: (n) => {
        if (!getAuthor() && who !== authorSlot()) return host.notice('Mezitím se přihlásil jiný účet – zadejte jeho jméno.');
        if (!giveAuthor(n)) host.notice('Jméno se na tomto zařízení nepodařilo uložit – platí do zavření aplikace.');
      },
      addSuggested: () => this.addSuggested(),
      manageStatuses: () => this.view.open('statuses'),
    };
    this.view = new WorkView({
      project: () => host.project(),
      ui: this.ui,
      locked: () => this.locked(),
      edit: (fn, say) => this.edit(fn, say),
      undo: () => host.undo(),
      redo: () => host.redo(),
      scenes: () => host.scenes().map((s) => ({ id: s.id, label: `${s.label}. ${s.heading || 'Scéna'}` })),
      cards: () => host.project().beatBoard.beats.map((b) => ({ id: b.id, label: b.title.trim() || 'Kartička bez názvu' })),
      refName: (r) => this.refName(r),
      openRef: (r) => {
        this.view.dlg.close();
        if (r.k === 'scene') host.openScene(r.id);
        else host.openCard(r.id);
      },
      say: (t) => host.notice(t),
      lost: (...a) => host.lost?.(...a),
    });
  }

  /** Me: the author's name and, when signed in, the account (D-174 Q1); null = no name set. */
  me(): WorkPerson | null {
    return personOf(getAuthor(), this.host.uid());
  }

  /**
   * Why the section can't be changed now: read-only, or a shared project whose section is unknown here (its
   * file from before it) until the shared one is shown – a change then could overwrite collaborators' (as D-147).
   */
  locked(): string | null {
    const ro = this.host.readOnly();
    if (ro) return ro;
    const p = this.host.project();
    if (p.share && !p.work) return `Úkoly a stavy sdíleného projektu půjde upravit, až se zobrazí jeho sdílený stav${this.host.noCloud ? `. ${NO_CLOUD}` : ' (připojení k internetu a přihlášení).'}`;
    return null;
  }

  /** An edit of the project's section: applied now and recorded as one step of the editor's Zpět / Znovu. */
  edit(fn: (w: ProjectWork) => unknown, say?: string): boolean {
    const why = this.locked();
    if (why) {
      this.host.notice(why);
      return false;
    }
    const p = this.host.project();
    const step = editWork(p, fn);
    if (!step) return false;
    // Zpět / Znovu change only what the step names; changed meanwhile by a collaborator = skipped, said (D-140).
    const run = (dir: 'undo' | 'redo') => {
      const r = applyWorkStep(this.host.project(), step, dir);
      if (r === 'skipped') this.host.notice(UNDO_SKIPPED);
      if (r === 'applied') this.changed();
    };
    this.host.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
    this.changed();
    if (say) this.host.notice(say);
    return true;
  }

  /** The author's name is known – asked for first when it is not (false = not given). */
  async ensureMe(): Promise<boolean> {
    if (this.me()) return true;
    const n = await this.ui.askName('Vaše jméno (podle něj se poznají vaše kartičky)');
    if (!n) return false;
    this.ui.setMyName(n);
    return !!this.me();
  }

  /** „Přidat navržené stavy“ (Beat Board): one step of the editor's history; then the menus offer them. */
  addSuggested(): boolean {
    let had = false;
    const ok = this.edit((w) => {
      had = w.statuses.length > 0;
      addSuggestedStatuses(w);
    }, `Přidány navržené stavy ${SUGGESTED_STATUSES.map((s) => s.name).join(', ')} – stav teď vyberte v nabídce Stav. (Vrátí je Zpět v Editoru, ne na plátně.)`);
    // The menu was older than the project's statuses (a collaborator added some meanwhile): nothing added.
    if (had) this.host.notice(SUGGESTED_HAD);
    return ok;
  }

  /** Sets a mark's status – a suggested status is added in the same step (one Zpět). */
  editStatusMark(key: string, c: StatusChoice, what: string): boolean {
    let id = '';
    let full = false;
    const ok = this.edit((w) => {
      id = pickStatus(w, c);
      full = typeof c !== 'string' && !id;
      if (!full) setWorkMark(w, key, { s: id });
    });
    if (full) this.host.notice(STATUSES_FULL);
    if (ok) {
      const st = statusOf(workOf(this.host.project()), id);
      this.host.notice(st ? `${what}: ${statusName(st)}.` : `${what} zrušen.`);
    }
    return ok;
  }

  /** The section changed (an edit, Zpět, a collaborator): the dialog and the Hub's memory follow. */
  changed() {
    this.host.changed();
    this.refresh();
  }

  /** Redraws the dialog and remembers the script's status for the Hub (after any change of the project). */
  refresh() {
    this.view.refresh();
    this.remember();
  }

  /** The script's status of the open project, remembered on this device for the Hub (D-174 Q3). */
  remember() {
    const p = this.host.project();
    // The owner's file carries the share; a colleague's project only the open session knows (#566).
    // Shared by another account than the one signed in now: its status is not this one's (#606).
    const me = this.host.uid();
    const pid = (!me || p.share?.owner === me ? p.share?.pid : null) || this.host.sharedPid?.() || null;
    // A shared project whose section is not known yet (before the shared state, offline) says nothing.
    if ((pid || p.share) && !p.work) return;
    // Under every key the Hub shows it by: shared (guests' list) and its file (the owner's card).
    const who = personSlot();
    const keys = [pid ? `share:${pid}` : null, this.host.locKey()].filter((k): k is string => !!k).map((k) => statusKey(who, k));
    const s = statusOf(workOf(p), scriptMark(p)?.s);
    const map = getSetting('hubStatus');
    const next = keys.reduce((m, k) => withHubStatus(m, k, s ? { n: statusName(s), c: s.color } : null), map);
    if (next !== map) setSetting('hubStatus', next);
  }

  private refName(r: WorkRef): string {
    if (r.k === 'scene') {
      const s = this.host.scenes().find((x) => x.id === r.id);
      return s ? `Sc. ${s.label}` : '';
    }
    const b = this.host.project().beatBoard.beats.find((x) => x.id === r.id);
    return b ? b.title.trim() || 'Kartička bez názvu' : '';
  }

  // ------------------------------------------------------------------ scenes (the scene panel)

  /** „Přiřadit“ / „Stav“ of a scene in the scene panel's menu. */
  sceneMenus(sceneId: string): MenuItem[] {
    const m = sceneMark(this.host.project(), sceneId);
    const off = !!this.locked();
    const key = sceneKey(sceneId);
    return [
      { separator: true, label: '' },
      { label: 'Přiřadit scénu', disabled: off, submenu: off ? undefined : assignItems(this.ui, m?.a, (p) => this.edit((w) => setWorkMark(w, key, { a: p }), p ? `Scéna přiřazena: ${p.n}.` : 'Přiřazení scény zrušeno.')) },
      {
        label: 'Stav scény',
        disabled: off,
        submenu: off
          ? undefined
          : statusItems(this.ui, m?.s, (c) => this.editStatusMark(key, c, 'Stav scény')),
      },
    ];
  }

  sceneChips(sceneId: string): HTMLElement | null {
    const p = this.host.project();
    return markChips(workOf(p), sceneMark(p, sceneId), this.me());
  }

  sceneWords(sceneId: string): string {
    const p = this.host.project();
    return markWords(workOf(p), sceneMark(p, sceneId), this.me());
  }

  /** The filter of the scene panel: Moje scény, Stav: …, Bez stavu – only when there is something to filter by. */
  sceneFilters(): { value: string; label: string }[] {
    const p = this.host.project();
    const w = workOf(p);
    const marks = Object.entries(w.marks).filter(([k]) => k.startsWith('s:'));
    if (!marks.length && !w.statuses.length) return [];
    const out: { value: string; label: string }[] = [];
    if (this.me()) out.push({ value: 'me', label: 'Moje scény' });
    for (const s of w.statuses) out.push({ value: `s:${s.id}`, label: `Stav: ${statusName(s)}` });
    out.push({ value: 's:-', label: 'Bez stavu' });
    return out;
  }

  scenePasses(sceneId: string, filter: string): boolean {
    const p = this.host.project();
    const m = sceneMark(p, sceneId);
    if (filter === 'me') return isMine(m?.a, this.me());
    if (filter.startsWith('s:')) return passesStatus(workOf(p), m, filter.slice(2));
    return true;
  }

  /** Opens the dialog (palette, File menu). */
  open(tab: 'tasks' | 'statuses' = 'tasks') {
    this.view.open(tab);
  }

  /** A menu of the script's status at an element (the status bar). */
  scriptStatusMenu(anchor: HTMLElement) {
    const p = this.host.project();
    const m = scriptMark(p);
    const r = anchor.getBoundingClientRect();
    const off = !!this.locked();
    showContextMenu(
      r.left,
      r.top - 4,
      off
        ? [{ label: this.locked() ?? '', disabled: true }]
        : statusItems(this.ui, m?.s, (c) => this.editStatusMark('p', c, 'Stav scénáře')),
      { opener: anchor, label: 'Stav' },
    );
  }
}
