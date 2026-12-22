/**
 * „Lidé“ in the sharing dialog (D-183): the people a shared project is shared with by e-mail and their
 * roles. The owner and a Správce add, change and remove them (with „Vrátit“ after a removal) and can bring
 * the people of another project at once; everybody else sees the list. Writes go through `calls.update`
 * (a Firestore transaction, firestore.ts) – tested with fakes in tests/people-dom-test.ts.
 */
import { addError, mergePeople, normEmail, PERSON_ROLES, restorePerson, ROLE_HINT, ROLE_LABEL, withoutPerson, withPerson, type Person, type PersonRole } from './people';

export interface PeopleCalls {
  /** Changes the list as the server has it now; resolves with the list written. */
  update(change: (now: Person[]) => Person[]): Promise<Person[]>;
  /** Other shared projects the account manages, with their people (for „Přidat lidi z jiného projektu“). */
  otherProjects(): Promise<{ id: string; title: string; people: Person[] }[]>;
}

export interface PeopleOpts {
  people: Person[];
  /** The account may change the list (owner or Správce). */
  manage: boolean;
  /** The account's own e-mails (never added). */
  ownEmails: string[];
  calls: PeopleCalls;
  /** The list changed (written). */
  changed?(list: Person[]): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  return b;
}

const errText = (e: unknown) =>
  (e as { code?: unknown } | null)?.code === 'permission-denied'
    ? 'Na změnu seznamu lidí nemáte oprávnění (nebo vlastník ještě nenasadil nová pravidla Firebase).'
    : 'Seznam lidí se nepodařilo uložit. Jste připojení k internetu? Zkuste to znovu.';

function roleSelect(value: PersonRole, label: string): HTMLSelectElement {
  const s = h('select', 'people-role');
  s.setAttribute('aria-label', label);
  for (const r of PERSON_ROLES) {
    const o = h('option', '', ROLE_LABEL[r]);
    o.value = r;
    o.title = ROLE_HINT[r];
    s.append(o);
  }
  s.value = value;
  return s;
}

export function peopleSection(opts: PeopleOpts): HTMLElement {
  let list = [...opts.people];
  const box = h('section', 'people');
  const head = h('h3');
  const rows = h('div', 'people-list');
  rows.setAttribute('role', 'list');
  const say = h('p', 'acc-error');
  say.setAttribute('role', 'alert');
  const undo = h('div', 'people-undo');
  undo.hidden = true;
  undo.setAttribute('role', 'status');
  let busy = false;

  const write = async (change: (now: Person[]) => Person[]): Promise<boolean> => {
    if (busy) return false;
    busy = true;
    box.setAttribute('aria-busy', 'true');
    say.textContent = '';
    try {
      list = await opts.calls.update(change);
      opts.changed?.(list);
      render();
      return true;
    } catch (e) {
      say.textContent = errText(e);
      render(); // the select shows the stored role again
      return false;
    } finally {
      busy = false;
      box.removeAttribute('aria-busy');
    }
  };

  const showUndo = (p: Person, at: number) => {
    undo.replaceChildren(document.createTextNode(`Odebráno: ${p.email} `));
    const back = btn('btn small', 'Vrátit');
    back.addEventListener('click', async () => {
      if (await write((now) => restorePerson(now, p, at))) {
        undo.hidden = true;
        undo.replaceChildren();
      }
    });
    undo.append(back);
    undo.hidden = false;
    back.focus();
  };

  const render = () => {
    head.textContent = `Lidé (${list.length})`;
    rows.replaceChildren();
    if (!list.length) rows.append(h('div', 'muted small', opts.manage ? 'Zatím s nikým podle e-mailu.' : 'Nikdo podle e-mailu.'));
    list.forEach((p, i) => {
      const row = h('div', 'people-row');
      row.setAttribute('role', 'listitem');
      row.append(h('span', 'people-email', p.email));
      if (opts.manage) {
        const sel = roleSelect(p.role, `Role – ${p.email}`);
        sel.addEventListener('change', () => void write((now) => withPerson(now, p.email, sel.value as PersonRole)));
        const rm = btn('btn small', 'Odebrat');
        rm.setAttribute('aria-label', `Odebrat ${p.email}`);
        rm.addEventListener('click', async () => {
          if (await write((now) => withoutPerson(now, p.email))) showUndo(p, i);
        });
        row.append(sel, rm);
      } else row.append(h('span', 'people-role-text muted', ROLE_LABEL[p.role]));
      rows.append(row);
    });
  };

  box.append(head);
  if (opts.manage) {
    const add = h('div', 'people-add');
    const input = h('input', 'people-input');
    input.type = 'email';
    input.inputMode = 'email';
    input.autocomplete = 'off';
    input.placeholder = 'e-mail kolegy';
    input.setAttribute('aria-label', 'E-mail člověka, se kterým projekt sdílíte');
    const role = roleSelect('editor', 'Role nového člověka');
    const go = btn('btn', 'Přidat');
    const doAdd = async () => {
      const email = normEmail(input.value);
      const why = addError(list, email, opts.ownEmails);
      if (why) {
        say.textContent = why;
        return input.focus();
      }
      if (await write((now) => (addError(now, email, opts.ownEmails) ? now : withPerson(now, email, role.value as PersonRole)))) {
        input.value = '';
        input.focus();
      }
    };
    go.addEventListener('click', () => void doAdd());
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault(); // never submits (closes) the dialog
      void doAdd();
    });
    add.append(input, role, go);
    box.append(add);
  }
  box.append(say, rows, undo);

  if (opts.manage) {
    const from = btn('btn-link', 'Přidat lidi z jiného projektu…');
    const pick = h('div', 'people-from');
    pick.hidden = true;
    from.addEventListener('click', async () => {
      from.disabled = true;
      try {
        const others = (await opts.calls.otherProjects()).filter((p) => p.people.length);
        pick.replaceChildren();
        if (!others.length) {
          pick.append(h('p', 'muted small', 'Žádný jiný váš sdílený projekt zatím nemá lidi.'));
        } else {
          const sel = h('select');
          sel.setAttribute('aria-label', 'Projekt, ze kterého přidat lidi');
          for (const p of others) {
            const o = h('option', '', `${p.title} (${p.people.length})`);
            o.value = p.id;
            sel.append(o);
          }
          const go = btn('btn', 'Přidat jejich lidi');
          go.addEventListener('click', async () => {
            const src = others.find((p) => p.id === sel.value);
            if (!src) return;
            let added = 0;
            let over = 0;
            const ok = await write((now) => {
              const m = mergePeople(now, src.people, opts.ownEmails);
              added = m.added;
              over = m.over;
              return m.list;
            });
            if (!ok) return;
            pick.hidden = true;
            say.textContent = added
              ? `Přidáno ${added} ${added === 1 ? 'člověk' : added < 5 ? 'lidé' : 'lidí'}${over ? `, ${over} se nevešlo (nejvýš 50)` : ''}.`
              : 'Všichni z toho projektu už v seznamu jsou.';
          });
          pick.append(sel, go);
        }
        pick.hidden = false;
      } catch {
        say.textContent = 'Seznam projektů se nepodařilo načíst. Zkuste to znovu.';
      } finally {
        from.disabled = false;
      }
    });
    box.append(from, pick);
    box.append(
      h(
        'p',
        'muted small',
        'Člověk se přihlásí účtem s tímto e-mailem (přes Google, nebo e-mailem a heslem s ověřeným e-mailem) a projekt najde v Projektech v části „Sdíleno se mnou“. Aplikace mu e-mail neposílá – dejte mu vědět sami.',
      ),
    );
  }
  render();
  return box;
}
