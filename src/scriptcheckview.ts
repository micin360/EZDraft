/**
 * Script check panel (#180, D-123): findings of checkScript grouped by kind, a click jumps to the place,
 * "Ignorovat" hides a finding on this device only. Re-checked 0.5 s after a change, only while open.
 * #241: the format findings have a one-click fix (applied by the host as one undoable step), F8 / Shift+F8
 * (and the bar's buttons) go to the next / previous finding in the script.
 */
import { announce } from './announce';
import type { Project } from './types';
import { CHECKS, checkScript, fixable, loadIgnored, saveIgnored, scriptOrder, stepFinding, type Finding } from './scriptcheck';

export interface ScriptCheckHost {
  project(): Project;
  /** Key of the open project for the hidden findings (its place: file, Drive, shared, unsaved). */
  projKey(): string;
  goToBlock(id: string): void;
  openInBible(entityId: string): void;
  showPanel(open: boolean): void;
  /** Back to the script after Esc. */
  restoreCaret(): void;
  storage(): Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Index of the script element with the caret (where F8 starts from). */
  caretIndex(): number;
  /**
   * Applies a finding's fix as one undoable step: `at` = index of the fixed element (of the one after a
   * deleted one), else why not (stale, read-only).
   */
  fix(f: Finding): FixOutcome | Promise<FixOutcome>;
  readOnly(): boolean;
  /** The element with the caret while the script is focused (an empty one is not reported yet), else null. */
  caretBlockId(): string | null;
}

/**
 * A fix done (`at` = index of the fixed element, of the one after a deleted one), not done (why: stale,
 * read-only) or cancelled by the user (the question about a merged scene's links, #245).
 */
export type FixOutcome = { at: number } | { error: string } | { cancelled: true };

/** Shortcuts of the next / previous finding (tooltips, the File menu). */
export const NEXT_KEY = 'F8';
export const PREV_KEY = 'Shift+F8';

/** Delay of the re-check after an edit. */
export const RECHECK_MS = 500;
/** Findings drawn per group (the panel stays quick with a huge number of them). */
export const GROUP_MAX = 100;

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

const SEVERITY: Record<Finding['severity'], string> = { error: 'Chyba', warn: 'Upozornění', tip: 'Tip' };

export class ScriptCheckPanel {
  isOpen = false;
  showHidden = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ignored = new Set<string>();
  private ignoredFor = '';
  /** The finding gone to last with F8 / Shift+F8 (marked in the list). */
  private current: string | null = null;
  /** Said once in the summary after an action (a fix that could not be done). */
  private flash = '';
  /** Findings listed now (hidden ones only when shown). */
  private shown: Finding[] = [];
  /** After a fix from the panel: F8 goes on from there (just before the fixed place) while the caret stays. */
  private anchor: { pos: number; caret: number } | null = null;

  constructor(
    private panel: HTMLElement,
    private host: ScriptCheckHost,
  ) {
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      this.open(false);
      this.host.restoreCaret();
    });
  }

  open(v: boolean) {
    this.isOpen = v;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.host.showPanel(v);
    if (v) this.render();
  }

  toggle() {
    this.open(!this.isOpen);
  }

  /** After an edit or another project: checked again a moment later (now = at once). */
  refresh(now = false) {
    if (!this.isOpen) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (now) this.render();
    else
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.isOpen) this.render();
      }, RECHECK_MS);
  }

  /**
   * Goes to the next (1) / previous (-1) finding with a place in the script, from the caret (or from the
   * finding gone to last), round the end. Opens the panel when closed.
   */
  step(dir: 1 | -1) {
    if (!this.isOpen) this.open(true);
    else this.render();
    const blocks = this.host.project().blocks;
    const list = scriptOrder(blocks, this.shown);
    const caret = this.host.caretIndex();
    const from = this.anchor && this.anchor.caret === caret ? this.anchor.pos : caret;
    this.anchor = null;
    const id = stepFinding(list, from, this.current, dir);
    const f = id ? this.shown.find((x) => x.id === id) : undefined;
    const sum = this.panel.querySelector('.ck-summary');
    if (!f?.blockId) {
      if (sum) sum.textContent = 'Ve scénáři není žádný problém, na který by šlo přejít.';
      return;
    }
    this.current = f.id;
    this.markCurrent(true);
    if (sum) sum.textContent = `Problém ${list.findIndex((x) => x.id === f.id) + 1} z ${list.length}: ${f.text}`;
    this.goneTo = f.blockId;
    this.host.goToBlock(f.blockId);
  }

  private markCurrent(scroll = false) {
    for (const li of Array.from(this.panel.querySelectorAll<HTMLElement>('.ck-current'))) {
      li.classList.remove('ck-current');
      li.querySelector('[data-role="go"]')?.removeAttribute('aria-current');
    }
    if (!this.current) return;
    const li = this.panel.querySelector<HTMLElement>(`[data-fid="${CSS.escape(this.current)}"]`);
    if (!li) return;
    li.classList.add('ck-current');
    li.querySelector('[data-role="go"]')?.setAttribute('aria-current', 'true');
    if (scroll) li.scrollIntoView?.({ block: 'nearest' });
  }

  private fixing = false;
  /** The element gone to last from the list (F8, a click on a finding). */
  private goneTo: string | null = null;

  /** A fix from its button: at once, or after the host's question (a merged scene's links, #245). */
  private applyFix(f: Finding) {
    if (this.fixing) return; // a question about a fix is open
    const wasInPanel = this.panel.contains(document.activeElement);
    const out = this.host.fix(f);
    if (!(out instanceof Promise)) return this.fixDone(f, out, wasInPanel);
    this.fixing = true;
    void out
      .then((r) => this.fixDone(f, r, wasInPanel), () => this.fixDone(f, { error: 'Opravu se nepodařilo provést.' }, wasInPanel))
      .finally(() => (this.fixing = false));
  }

  private fixDone(f: Finding, r: FixOutcome, wasInPanel: boolean) {
    if (!this.isOpen) return;
    if ('error' in r) this.flash = r.error;
    // Between the element before and the fixed one: F8 finds what is left there, Shift+F8 what is before.
    else if ('at' in r) this.anchor = { pos: r.at - 0.5, caret: this.host.caretIndex() };
    // The focus stays in the panel (on the neighbour, or on the same finding after „Zrušit“) – unless the
    // fix put the caret into the script.
    const inScript = this.host.caretBlockId() !== null;
    this.render(wasInPanel && !inScript ? f.id : undefined);
  }

  private loadIgnored() {
    const key = this.host.projKey();
    if (key === this.ignoredFor) return;
    this.ignoredFor = key;
    const st = this.host.storage();
    this.ignored = st ? loadIgnored(st, key) : new Set();
  }

  private setIgnored(id: string, on: boolean) {
    if (on) this.ignored.add(id);
    else this.ignored.delete(id);
    const st = this.host.storage();
    if (st) saveIgnored(st, this.ignoredFor, this.ignored);
    this.render(id);
  }

  /** Draws the panel; `focusId` = the finding whose button had focus (kept on it, or on its neighbour). */
  render(focusId?: string) {
    this.loadIgnored();
    const p = this.panel;
    const active = p.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const keep = focusId ?? active?.closest<HTMLElement>('[data-fid]')?.dataset.fid;
    const keepRole = active?.dataset.role ?? 'go';

    const head = h('div', 'sn-head');
    head.append(h('strong', '', 'Kontrola scénáře'), h('span', 'spacer'));
    const close = btn('btn icon panel-close', '×', 'Zavřít panel (Esc)');
    close.addEventListener('click', () => {
      this.open(false);
      this.host.restoreCaret();
    });
    head.append(close);

    // An empty element with the caret is being written – unless it was gone to from the list (F8, a click):
    // then it is the finding to fix (D-139).
    const caret = this.host.caretBlockId();
    const res = checkScript(this.host.project(), { caretBlockId: caret !== this.goneTo ? caret : null });
    // Hidden ids that no longer match a finding are kept: the finding may come back (undo).
    const shown = res.findings.filter((f) => this.showHidden || !this.ignored.has(f.id));
    const hidden = res.findings.filter((f) => this.ignored.has(f.id)).length;

    const bar = h('div', 'ck-bar');
    const sum = h('p', 'ck-summary');
    const visible = res.findings.length - hidden;
    sum.textContent = visible ? `Nálezů: ${visible}` : 'Bez nálezů';
    if (hidden) sum.textContent += ` · skrytých: ${hidden}`;
    if (this.flash) {
      sum.textContent += ` · ${this.flash}`;
      announce(this.flash);
    }
    this.flash = '';
    bar.append(sum);
    // Next / previous finding in the script (F8 / Shift+F8, #241).
    const inScript = shown.some((f) => f.blockId);
    const nav = h('div', 'ck-nav');
    const prev = btn('btn icon', '‹', `Předchozí problém (${PREV_KEY})`);
    prev.title = `Předchozí problém (${PREV_KEY})`;
    prev.setAttribute('aria-keyshortcuts', PREV_KEY);
    prev.dataset.role = 'prev';
    const next = btn('btn icon', '›', `Další problém (${NEXT_KEY})`);
    next.title = `Další problém (${NEXT_KEY})`;
    next.setAttribute('aria-keyshortcuts', NEXT_KEY);
    next.dataset.role = 'next';
    prev.disabled = next.disabled = !inScript;
    prev.addEventListener('click', () => this.step(-1));
    next.addEventListener('click', () => this.step(1));
    nav.append(prev, next);
    bar.append(nav);
    if (hidden || this.showHidden) {
      const lab = h('label', 'check small');
      const cb = h('input');
      cb.type = 'checkbox';
      cb.checked = this.showHidden;
      cb.dataset.role = 'show-hidden';
      cb.addEventListener('change', () => {
        this.showHidden = cb.checked;
        this.render();
        this.panel.querySelector<HTMLInputElement>('[data-role="show-hidden"]')?.focus();
      });
      lab.append(cb, document.createTextNode(' Ukázat skryté'));
      bar.append(lab);
    }

    const body = h('div', 'ck-body');
    if (res.similarSkipped) body.append(h('p', 'muted small', 'Scénář má příliš mnoho různých jmen nebo míst – podobné zápisy se nekontrolují.'));
    if (res.similarMore) body.append(h('p', 'muted small', `Dalších podobných zápisů: ${res.similarMore} – nejdřív opravte nebo skryjte ty v seznamu.`));
    if (!shown.length) {
      const empty = !this.host.project().blocks.some((b) => b.text.trim());
      body.append(
        h(
          'p',
          'sn-empty',
          res.findings.length
            ? 'Všechny nálezy jsou skryté.'
            : empty
              ? 'Scénář je prázdný. Kontrola hledá chyby formátu a nejednotné zápisy jmen a míst.'
              : 'Kontrola nenašla nic k opravě – formát i zápisy jmen a míst jsou v pořádku.',
        ),
      );
    }
    const ids: string[] = [];
    for (const c of CHECKS) {
      const list = shown.filter((f) => f.kind === c.kind);
      if (!list.length) continue;
      const sec = h('section', `ck-group ck-${c.severity}`);
      const title = h('h3', '', c.title);
      title.append(h('span', 'ck-count', ` ${list.length}`));
      sec.append(title);
      if (c.hint) sec.append(h('p', 'muted small', c.hint));
      const ul = h('ul', 'ck-list');
      for (const f of list.slice(0, GROUP_MAX)) {
        ids.push(f.id);
        const off = this.ignored.has(f.id);
        const li = h('li', off ? 'ck-item ck-off' : 'ck-item');
        li.dataset.fid = f.id;
        const go = btn('ck-go', '');
        go.dataset.role = 'go';
        go.append(h('span', 'ck-sr', `${SEVERITY[f.severity]}: `), h('span', 'ck-text', f.text));
        if (f.where) go.append(h('span', 'ck-where', f.where));
        go.title = f.entityId ? 'Otevřít v Bibli' : 'Přejít na místo ve scénáři';
        go.addEventListener('click', () => {
          if (f.entityId) this.host.openInBible(f.entityId);
          else if (f.blockId) {
            this.goneTo = f.blockId;
            this.host.goToBlock(f.blockId);
          }
        });
        li.append(go);
        if (c.fix && fixable(f) && !off) {
          const fx = btn('btn ck-fix', c.fix, `${c.fixHint ?? c.fix} (vrátit jde Ctrl+Z)`);
          fx.dataset.role = 'fix';
          const ro = this.host.readOnly();
          fx.disabled = ro;
          fx.title = ro ? 'Projekt je jen pro čtení' : `${c.fixHint ?? c.fix} – vrátit jde Ctrl+Z`;
          fx.addEventListener('click', (e) => {
            if (e.detail > 1) return; // a double click fixes one finding, not its neighbour moved under the pointer
            this.applyFix(f);
          });
          li.append(fx);
        }
        const tog = btn('btn ck-ignore', off ? 'Vrátit' : 'Ignorovat', off ? 'Vrátit skrytý nález' : 'Skrýt nález v tomto zařízení');
        tog.dataset.role = 'toggle';
        tog.addEventListener('click', () => this.setIgnored(f.id, !off));
        li.append(tog);
        ul.append(li);
      }
      sec.append(ul);
      if (list.length > GROUP_MAX) sec.append(h('p', 'muted small', `… a dalších ${list.length - GROUP_MAX}. Po opravě nebo skrytí se ukážou.`));
      body.append(sec);
    }
    // The list keeps its scroll position (re-checked while the caret moves, #245).
    const scrolled = p.querySelector<HTMLElement>('.ck-body')?.scrollTop ?? 0;
    p.replaceChildren(head, bar, body);
    body.scrollTop = scrolled;
    this.shown = shown;
    this.markCurrent();

    // Focus stays where it was: the same finding, else its neighbour, else the panel's close button.
    if (keep || active) {
      const at = keep ? ids.indexOf(keep) : -1;
      const target =
        (at >= 0 && p.querySelector<HTMLElement>(`[data-fid="${CSS.escape(keep!)}"] [data-role="${keepRole}"]`)) ||
        (keep && p.querySelectorAll<HTMLElement>('.ck-item [data-role="go"]')[Math.max(0, Math.min(this.lastIndex(keep), ids.length - 1))]) ||
        (active ? close : null);
      target?.focus();
    }
    this.order = ids;
  }

  private order: string[] = [];
  private lastIndex(id: string): number {
    const i = this.order.indexOf(id);
    return i < 0 ? 0 : i;
  }
}
