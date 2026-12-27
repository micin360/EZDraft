/**
 * The „Cílový počet stran“ dialog (#281, D-148): the target, the pages now against it, „Přizpůsobit
 * automaticky“ and „Obnovit standard“. Every change is one step of Zpět / Znovu (the host records it);
 * the logic is in pagelayout.ts. Not modal for the data: the numbers follow the script while it is open.
 */
import { openModal } from './focusreturn';
import { sameProjectStill } from './projectturn';
import { OTHER_PROJECT } from './askdelete';
import { announce } from './announce';
import {
  describeGeometry,
  fitLayout,
  fitMessage,
  geometryStep,
  hasFitted,
  keepsStandard,
  layoutFields,
  pagesWord,
  resetStep,
  targetDiff,
  targetStep,
  type LayoutStep,
} from './pagelayout';
import { shortcutLetter } from './keys';
import { tellOver } from './formsave';
import { pageRules } from './paginate';
import { TARGET_MAX, type Project } from './types';

/** `f` with a step's outcome: now, or once the question before it is answered (#345). */
/** `other` = another project was opened while the step was asked about (#775; the host said it). */
const settled = (r: boolean | Promise<boolean>, f: (ok: boolean) => void, other: () => void) => {
  if (typeof r === 'boolean') return f(r);
  const still = sameProjectStill();
  void r.then((ok) => (still() ? f(ok) : other()));
};

export interface PageTargetHost {
  project(): Project;
  /** Pages of the script now (with the layout in use). */
  pages(): number;
  /** Why the layout can't be changed now (read-only), or null. */
  locked(): string | null;
  /**
   * Applies and records a step (one Zpět) and then tells recorded(); false = refused. Adding A-pages to locked
   * pages (#345) is asked first: a Promise of the answer, false = declined (nothing changed).
   */
  step(s: LayoutStep): boolean | Promise<boolean>;
  /** A short message (the status line of the app). */
  say(msg: string): void;
  openSettings(): void;
  /** Takes typing not yet tracked into the project (before the script is measured). */
  flush(): void;
  /** Zpět / Znovu of the app's history (the dialog calls them only for its own steps). */
  undo(): void;
  redo(): void;
}

/** The status bar's „/ 90 (+4)“ – empty without a target. */
export function statusTargetText(pages: number, target: number | undefined): string {
  if (target === undefined) return '';
  const d = pages - target;
  return d === 0 ? `/ ${target} ✓` : `/ ${target} (${d > 0 ? '+' : '−'}${Math.abs(d)})`;
}

/** Words for a screen reader / tooltip of the status bar's pages. */
export function statusTargetLabel(pages: number, target: number | undefined): string {
  const now = `${pages} ${pagesWord(pages)}`;
  return target === undefined ? `${now} – cílový počet stran nastavíte kliknutím` : `${now}, cíl ${target} – ${targetDiff(pages, target)}`;
}

/** Said when a collaborator set another target under the question about locked pages: theirs stays. */
export const TARGET_CHANGED = 'Cílový počet stran mezitím změnil kolega, zůstal ten jeho.';

export class PageTargetView {
  readonly dlg: HTMLDialogElement;
  private input: HTMLInputElement;
  private now: HTMLElement;
  private layout: HTMLElement;
  private err: HTMLElement;
  /** Layout steps made while the dialog is open (its Ctrl+Z / Ctrl+Shift+Z reach only these) and of them undone. */
  private done = 0;
  private undone = 0;

  constructor(private host: PageTargetHost) {
    const d = document.createElement('dialog');
    d.className = 'target-dialog';
    d.setAttribute('aria-labelledby', 'pt-title');
    // Static markup only – numbers go in through textContent / value.
    d.innerHTML = `
      <form method="dialog" class="pt-form">
        <h2 id="pt-title">Cílový počet stran</h2>
        <p class="pt-now" role="status"></p>
        <div class="pt-row">
          <label class="pt-field">Cíl (stran)
            <input type="number" name="target" min="1" max="${TARGET_MAX}" step="1" inputmode="numeric" aria-describedby="pt-err">
          </label>
          <button type="button" class="btn" data-act="set">Nastavit cíl</button>
          <button type="button" class="btn" data-act="clear">Zrušit cíl</button>
        </div>
        <p id="pt-err" class="pt-err" hidden></p>
        <p class="pt-layout"></p>
        <p class="muted small">Přizpůsobení mírně mění jen horní okraj (0,75–1,25″), dolní okraj (0,5–1,25″) a řádkování (5,7–6,3 řádku na palec, ± 5 %); šířky prvků, zalomení řádků ani písmo se nemění. Platí pro editor, tisk a PDF, Sides, osnovu, statistiky i osminy v natáčecím plánu; stopáž se počítá podle standardních stran.</p>
        <div class="dlg-actions">
          <button type="button" class="btn" data-act="settings">Nastavení…</button>
          <button type="button" class="btn" data-act="reset">Obnovit standard</button>
          <button type="button" class="btn" data-act="fit">Přizpůsobit automaticky</button>
          <button class="btn primary" value="close">Hotovo</button>
        </div>
      </form>`;
    this.dlg = d;
    this.input = d.querySelector<HTMLInputElement>('input[name="target"]')!;
    this.now = d.querySelector<HTMLElement>('.pt-now')!;
    this.layout = d.querySelector<HTMLElement>('.pt-layout')!;
    this.err = d.querySelector<HTMLElement>('.pt-err')!;
    d.addEventListener('click', (e) => {
      if (e.target === d) return d.close();
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'set') this.commit();
      else if (act === 'clear') this.setTarget(null);
      else if (act === 'fit') this.fit();
      else if (act === 'reset') this.reset();
      else if (act === 'settings') host.openSettings();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault(); // not the form's submit (it would close the dialog)
      this.commit();
    });
    this.input.addEventListener('change', () => this.commit());
    // Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) outside the number field: Zpět / Znovu of the changes made in this
    // dialog only (#338, as the colours' #306); the field keeps its own. On the dialog itself, not only its
    // form: a key let through would be the browser's own undo – never the script's typing from before.
    d.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || t.tagName === 'INPUT') return;
      const k = shortcutLetter(e);
      if (k !== 'z' && k !== 'y') return;
      e.preventDefault();
      if (k === 'y' || e.shiftKey) {
        if (!this.undone) return;
        this.undone--;
        this.done++;
        this.host.redo();
      } else {
        if (!this.done) return;
        this.done--;
        this.undone++;
        this.host.undo();
      }
      this.refresh();
    });
    d.addEventListener('close', () => {
      this.done = 0;
      this.undone = 0;
    });
    document.body.append(d);
  }

  /** The target the field was last brought up to (undefined = none). */
  private base: number | undefined;

  /** Whether the project the field shows the target of (what is written there is for it) is still the open one (#775). */
  private still: () => boolean = () => true;

  open() {
    this.err.hidden = true;
    this.err.textContent = ''; // still the field's description
    this.input.removeAttribute('aria-invalid');
    this.base = this.host.project().pageLayout?.target;
    this.input.value = String(this.base ?? '');
    if (!this.dlg.open) openModal(this.dlg);
    this.refresh();
    this.input.focus();
  }

  /** The numbers and buttons as the project is now (called after every change of the script / layout). */
  refresh() {
    if (!this.dlg.open) return;
    const p = this.host.project();
    const f = layoutFields(p);
    const pages = this.host.pages();
    this.now.textContent =
      f.target === undefined ? `Aktuálně ${pages} ${pagesWord(pages)}. Cíl není nastaven.` : `Aktuálně ${pages} ${pagesWord(pages)} · cíl ${f.target} – ${targetDiff(pages, f.target)}.`;
    // The field follows the target unless the user has typed in it.
    if (document.activeElement !== this.input || (!this.input.validity?.badInput && this.input.value.trim() === String(this.base ?? ''))) {
      this.base = f.target;
      this.still = sameProjectStill();
      if (this.input.value !== String(f.target ?? '')) this.input.value = String(f.target ?? '');
    }
    const std = keepsStandard(p);
    this.layout.textContent = std
      ? `Rozvržení: standardní – projekt podle Nastavení zachovává standard${hasFitted(p) ? ` (uložené přizpůsobení: ${describeGeometry(f)})` : ''}.`
      : `Rozvržení: ${describeGeometry(f)}.`;
    const locked = this.host.locked();
    const q = (a: string) => this.dlg.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!;
    this.input.disabled = !!locked;
    q('set').disabled = !!locked;
    q('clear').disabled = !!locked || f.target === undefined;
    q('fit').disabled = !!locked || std || f.target === undefined;
    q('fit').title = std ? 'Projekt zachovává standardní rozvržení (Soubor › Nastavení…).' : f.target === undefined ? 'Nejdřív nastavte cíl.' : 'Mírně upraví okraje a řádkování, aby scénář měl cílový počet stran.';
    q('reset').disabled = !!locked || !hasFitted(p);
    if (locked) this.layout.textContent += ` ${locked}`;
  }

  /**
   * A layout step was recorded in the app's history (the host calls it for every one): made while the dialog is
   * open – here or in Nastavení opened from it – it is one its Ctrl+Z reaches; a new step clears Znovu.
   */
  recorded() {
    if (!this.dlg.open) return;
    this.done++;
    this.undone = 0;
  }

  /** The typed target: set (a valid number), cleared (empty), or said why not. */
  private commit() {
    if (!this.still()) {
      this.host.say(OTHER_PROJECT);
      this.err.hidden = true;
      this.err.textContent = '';
      this.input.removeAttribute('aria-invalid');
      return this.shown();
    }
    const raw = this.input.value.trim();
    // Text the number field can't read ("-", "1e") gives an empty value: said, never a cleared target (G4).
    if (!raw && !this.input.validity?.badInput) return this.setTarget(null, true);
    const n = raw ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > TARGET_MAX) {
      this.err.textContent = `Zadejte celé číslo od 1 do ${TARGET_MAX}.`;
      this.err.hidden = false;
      announce(this.err.textContent);
      this.input.setAttribute('aria-invalid', 'true');
      return;
    }
    this.setTarget(n, true);
  }

  /** `typed`: written in the field – over a target a collaborator has set since it was shown there (#688). */
  private setTarget(n: number | null, typed = false) {
    const was = layoutFields(this.host.project()).target;
    const over = typed && was !== this.base && was !== (n ?? undefined);
    this.err.hidden = true;
    this.err.textContent = ''; // still the field's description
    this.input.removeAttribute('aria-invalid');
    // Written back to what the field showed: no change – the collaborator's target stays.
    if (over && (n ?? undefined) === this.base) {
      this.base = was;
      this.input.value = String(was ?? '');
      return this.refresh();
    }
    const s = targetStep(this.host.project(), n);
    settled(s ? this.host.step(s) : true, (ok) => {
      // Declined: the field back to the target the project keeps.
      if (!ok) {
        this.input.value = String((this.base = layoutFields(this.host.project()).target) ?? '');
        if (this.base !== was) this.host.say(TARGET_CHANGED);
      } else {
        if (n === null) this.input.value = '';
        this.base = n ?? undefined;
        if (over) tellOver(this.host.project(), { col: 'f', item: 'pageLayout', field: 'target' }, String(n ?? ''), String(was ?? ''));
      }
      this.refresh();
    }, () => this.shown());
  }

  /** The dialog over another project: its numbers. */
  private shown() {
    this.base = layoutFields(this.host.project()).target;
    this.input.value = String(this.base ?? '');
    this.refresh();
  }

  /** „Přizpůsobit automaticky“ (also from the menu). */
  fit() {
    const why = this.host.locked();
    if (why) return this.host.say(why);
    this.host.flush();
    const p = this.host.project();
    const target = p.pageLayout?.target;
    if (target === undefined) return this.open();
    if (keepsStandard(p)) return this.host.say('Projekt zachovává standardní rozvržení – přizpůsobení povolíte v Soubor › Nastavení… (Stránky).');
    const r = fitLayout(p.blocks, p.pageSize, target, pageRules(p));
    const s = geometryStep(p, r.geometry);
    settled(s ? this.host.step(s) : true, (ok) => {
      // Fitted already (nothing changed): no step, so no „Zpět“ to promise. Declined: nothing said.
      if (ok) this.host.say(s || !r.reached || !hasFitted(p) ? fitMessage(r, target) : `Rozvržení už odpovídá cíli ${target} ${pagesWord(target)}: ${describeGeometry(r.geometry)}.`);
      this.refresh();
    }, () => this.shown());
  }

  /** „Obnovit standard“ (also from the menu): the standard margins and line spacing, the target stays. */
  reset() {
    const why = this.host.locked();
    if (why) return this.host.say(why);
    const s = resetStep(this.host.project());
    if (!s) return this.host.say('Rozvržení už je standardní.');
    settled(this.host.step(s), (ok) => {
      if (ok) this.host.say('Obnoveno standardní rozvržení stránek (okraje 1″, 6 řádků na palec). Vrátíte ho přes Zpět (Ctrl+Z).');
      this.refresh();
    }, () => this.shown());
  }
}
