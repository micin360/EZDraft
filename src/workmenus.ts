/**
 * Menus and chips of assignments and statuses (#348, D-174), shared by the Beat Board (cards, acts,
 * sequences), the scene panel, the script's status and the task list. The status and the person are
 * always words (the colour only beside the name – never the colour alone).
 */
import type { MenuItem } from './contextmenu';
import { initials, isMine, samePerson, statusName, statusOf, SUGGESTED_STATUSES, type StatusChoice } from './work';
import type { ProjectWork, WorkMark, WorkPerson } from './workdata';

/** What the menus need from the app. */
export interface WorkUi {
  work(): ProjectWork;
  /** Me as a person (the author's name + the account's uid); null = no name set. */
  me(): WorkPerson | null;
  /** The people offered (me first) – see knownPeople. */
  people(): WorkPerson[];
  /** Asks for a name (Jiné jméno… / my name when none is set); null = cancelled. */
  askName(title: string): Promise<string | null>;
  /** Sets my name (the author) – then it is offered as „Já“. */
  setMyName(name: string): void;
  /**
   * The suggested statuses put into the project – one step of the editor's history, said aloud (the Beat Board's
   * „Přidat navržené stavy“: its marks have their own history, so adding and picking are two actions – D-174).
   * false = nothing added (read-only, full).
   */
  addSuggested(): boolean;
  /** Opens the statuses' editor (Úkoly › Stavy). */
  manageStatuses(): void;
}

const check = (on: boolean, label: string) => (on ? `✓ ${label}` : label);

/** A person's label in menus: „Já (Jana)“ for me. */
export function personLabel(p: WorkPerson, me: WorkPerson | null): string {
  return isMine(p, me) ? `Já (${p.n})` : p.n;
}

/**
 * „Přiřadit“: me, the known people, „Jiné jméno…“, „Nikomu“. `current` = the person all the items have now
 * (undefined = none or different). `apply(null)` = nobody.
 */
export function assignItems(ui: WorkUi, current: WorkPerson | undefined, apply: (p: WorkPerson | null) => void): MenuItem[] {
  const me = ui.me();
  const items: MenuItem[] = [];
  if (!me)
    items.push({
      label: 'Já… (nastavit své jméno)',
      action: () =>
        void ui.askName('Vaše jméno').then((n) => {
          if (!n) return;
          ui.setMyName(n);
          const now = ui.me();
          if (now) apply(now);
        }),
    });
  for (const p of ui.people()) items.push({ label: check(samePerson(p, current), personLabel(p, me)), action: () => apply(p) });
  items.push({
    label: 'Jiné jméno…',
    action: () =>
      void ui.askName('Přiřadit komu').then((n) => {
        if (n) apply({ n });
      }),
  });
  items.push({ separator: true, label: '' }, { label: check(!current, 'Nikomu'), disabled: !current, action: () => apply(null) });
  return items;
}

/**
 * „Stav“: the project's statuses, „Bez stavu“, „Upravit stavy…“; `current` = the status all the items have now.
 * A project without statuses offers the suggested ones: picked directly (`apply` gets the suggestion – the
 * section's own marks add it in the same step), or with `addFirst` (Beat Board: its marks are in the canvas'
 * history) one item „Přidat navržené stavy“ – the menu then offers them to pick (two actions, D-174).
 */
export function statusItems(ui: WorkUi, current: string | undefined, apply: (c: StatusChoice) => void, addFirst = false): MenuItem[] {
  const w = ui.work();
  const items: MenuItem[] = [];
  if (w.statuses.length) for (const s of w.statuses) items.push({ label: check(s.id === current, statusName(s)), action: () => apply(s.id) });
  else if (addFirst) items.push({ label: `Přidat navržené stavy (${SUGGESTED_STATUSES.map((s) => s.name).join(', ')})`, action: () => void ui.addSuggested() });
  else
    for (const s of SUGGESTED_STATUSES)
      items.push({
        label: `${s.name} (navržený)`,
        action: () => apply({ name: s.name, color: s.color }),
      });
  items.push({ separator: true, label: '' }, { label: check(!statusOf(w, current), 'Bez stavu'), disabled: !current, action: () => apply('') });
  items.push({ label: 'Upravit stavy…', action: () => ui.manageStatuses() });
  return items;
}

/** A mark in words: „Jana · K revizi“ ('' = nothing to say). */
export function markWords(w: ProjectWork, m: WorkMark | undefined, me: WorkPerson | null): string {
  if (!m) return '';
  const s = statusOf(w, m.s);
  return [m.a ? `přiřazeno: ${isMine(m.a, me) ? `já (${m.a.n})` : m.a.n}` : '', s ? `stav: ${statusName(s)}` : ''].filter(Boolean).join(', ');
}

/** A mark as small chips (initials of the person, the status' dot and name); null = nothing. Hidden from screen readers. */
export function markChips(w: ProjectWork, m: WorkMark | undefined, me: WorkPerson | null): HTMLElement | null {
  if (!m) return null;
  const s = statusOf(w, m.s);
  if (!m.a && !s) return null;
  const box = document.createElement('span');
  box.className = 'wk-chips';
  box.setAttribute('aria-hidden', 'true');
  if (m.a) {
    const a = document.createElement('span');
    a.className = 'wk-person' + (isMine(m.a, me) ? ' mine' : '');
    a.textContent = initials(m.a.n);
    a.title = `Přiřazeno: ${m.a.n}${isMine(m.a, me) ? ' (já)' : ''}`;
    box.append(a);
  }
  if (s) {
    const st = document.createElement('span');
    st.className = 'wk-status';
    st.style.setProperty('--c', s.color);
    const dot = document.createElement('span');
    dot.className = 'wk-dot';
    const name = document.createElement('span');
    name.className = 'wk-status-name';
    name.textContent = statusName(s);
    st.append(dot, name);
    st.title = `Stav: ${statusName(s)}`;
    box.append(st);
  }
  return box;
}
