/**
 * Script check panel (#180, D-123): findings of checkScript grouped by kind, a click jumps to the place,
 * "Ignorovat" hides a finding on this device only. Re-checked 0.5 s after a change, only while open.
 */
import type { Project } from './types';
import { CHECKS, checkScript, loadIgnored, saveIgnored, type Finding } from './scriptcheck';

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
}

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

    const res = checkScript(this.host.project());
    // Hidden ids that no longer match a finding are kept: the finding may come back (undo).
    const shown = res.findings.filter((f) => this.showHidden || !this.ignored.has(f.id));
    const hidden = res.findings.filter((f) => this.ignored.has(f.id)).length;

    const bar = h('div', 'ck-bar');
    const sum = h('p', 'ck-summary');
    sum.setAttribute('role', 'status');
    const visible = res.findings.length - hidden;
    sum.textContent = visible ? `Nálezů: ${visible}` : 'Bez nálezů';
    if (hidden) sum.textContent += ` · skrytých: ${hidden}`;
    bar.append(sum);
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
          else if (f.blockId) this.host.goToBlock(f.blockId);
        });
        const tog = btn('btn ck-ignore', off ? 'Vrátit' : 'Ignorovat', off ? 'Vrátit skrytý nález' : 'Skrýt nález v tomto zařízení');
        tog.dataset.role = 'toggle';
        tog.addEventListener('click', () => this.setIgnored(f.id, !off));
        li.append(go, tog);
        ul.append(li);
      }
      sec.append(ul);
      if (list.length > GROUP_MAX) sec.append(h('p', 'muted small', `… a dalších ${list.length - GROUP_MAX}. Po opravě nebo skrytí se ukážou.`));
      body.append(sec);
    }
    p.replaceChildren(head, bar, body);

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
