/**
 * „Lidé“ in the sharing dialog (D-183): the people a shared project is shared with by e-mail and their
 * roles. The owner and a Správce add, change and remove them (with „Vrátit“ after a removal) and can bring
 * the people of another project at once; everybody else sees the list. Writes go through `calls.update`
 * (a Firestore transaction, firestore.ts: the change is made to the list as the server has it then, so
 * another Správce's change in between is kept) – tested with fakes in tests/account-dom-test.ts.
 * D-191: a person added is invited – each row says whether they wait („Čeká na přijetí“), accepted, or
 * declined („Odmítl(a) pozvánku“, „Pozvat znovu“); a waiting invitation is revoked („Odvolat“), sent again,
 * and „Napsat e-mail“ opens the inviter's mail program (nothing is sent by the app).
 */
import { stripInvisible } from '../shorttext';
import { addError, MAX_PEOPLE, mergePeople, normEmail, PERSON_ROLES, reinvited, restorePerson, ROLE_HINT, ROLE_LABEL, STATUS_LABEL, statusOf, withoutPerson, withPerson, withRole, type Person, type PersonRole } from './people';

export interface PeopleCalls {
  /**
   * Changes the list as the server has it now; resolves with the list written. `resend`: waiting people
   * whose invitation is missing get it again.
   */
  update(change: (now: Person[]) => Person[], resend?: string[]): Promise<Person[]>;
  /** „Napsat e-mail“: the inviter's mail program with a prepared text for `email` (nothing sent by the app). */
  mail?(email: string): Promise<void>;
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
  /** The list changed (written, or read again). */
  changed?(list: Person[]): void;
  /**
   * The list as the server has it now, read when the dialog opens (#560): `people` may be what the project
   * was opened with – someone may have accepted or declined since. Shown when it arrives, unless the list
   * was written meanwhile (the write's answer is newer). A failed read leaves the list as it is.
   */
  fresh?: Promise<Person[]>;
}

// E-mails come from the team document a Správce wrote: shown without invisible characters (D-120).
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = stripInvisible(text);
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
  const own = new Set(opts.ownEmails.map(normEmail));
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
  /** Writes started – a fresh read that arrives after one is older than the list it wrote. */
  let writes = 0;

  const write = async (change: (now: Person[]) => Person[], resend?: string[]): Promise<boolean> => {
    if (busy) return false;
    busy = true;
    writes++;
    box.setAttribute('aria-busy', 'true');
    say.textContent = '';
    try {
      list = await opts.calls.update(change, resend);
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
    undo.replaceChildren(document.createTextNode(`${statusOf(p) === 'pending' ? 'Pozvánka odvolána' : 'Odebráno'}: ${p.email} `));
    const back = btn('btn small', 'Vrátit');
    back.addEventListener('click', async () => {
      let full = false as boolean;
      const ok = await write((now) => {
        full = !now.some((q) => q.email === p.email) && now.length >= MAX_PEOPLE;
        return restorePerson(now, p, at);
      });
      if (!ok) return;
      undo.hidden = true;
      undo.replaceChildren();
      if (full) say.textContent = `${p.email} se už nevejde – projekt mezitím dosáhl ${MAX_PEOPLE} lidí.`;
      // Put back = invited again: only the person accepts (D-191).
      else if (statusOf(p) !== 'pending') say.textContent = `${p.email} dostal(a) novou pozvánku – projekt uvidí, až ji přijme.`;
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
      const status = statusOf(p);
      if (STATUS_LABEL[status]) row.append(h('span', `people-status people-${status} small`, STATUS_LABEL[status]));
      // A Správce's own row: not changed or removed from here (they would lock themselves out).
      const self = own.has(p.email);
      if (opts.manage && !self) {
        const sel = roleSelect(p.role, `Role – ${p.email}`);
        sel.addEventListener('change', async () => {
          let gone = false as boolean;
          const ok = await write((now) => {
            gone = !now.some((q) => q.email === p.email);
            return withRole(now, p.email, sel.value as PersonRole);
          });
          if (ok && gone) say.textContent = `${p.email} mezitím ze seznamu odebral někdo jiný.`;
        });
        row.append(sel);
        if (status === 'declined') {
          const again = btn('btn small', 'Pozvat znovu');
          again.setAttribute('aria-label', `Pozvat znovu ${p.email}`);
          again.addEventListener('click', async () => {
            if (!(await write((now) => reinvited(now, p.email)))) return;
            const now = list.find((q) => q.email === p.email);
            say.textContent = !now ? `${p.email} mezitím ze seznamu odebral někdo jiný.` : statusOf(now) === 'joined' ? `${p.email} už pozvánku přijal(a).` : `${p.email} má novou pozvánku.`;
          });
          row.append(again);
        }
        if (status === 'pending') {
          const resend = btn('btn small', 'Poslat znovu');
          resend.setAttribute('aria-label', `Poslat pozvánku znovu ${p.email}`);
          resend.title = 'Pozvánka chybí (třeba po starší verzi aplikace)? Tady ji vytvoříte znovu.';
          resend.addEventListener('click', async () => {
            if (!(await write((now) => now, [p.email]))) return;
            // Said as the server has it now (#560): they may have answered (or been removed) meanwhile.
            const now = list.find((q) => q.email === p.email);
            say.textContent = !now
              ? `${p.email} mezitím ze seznamu odebral někdo jiný.`
              : statusOf(now) === 'declined'
                ? `${p.email} pozvánku mezitím odmítl(a) – nová se neposlala. Můžete ho pozvat znovu („Pozvat znovu“).`
                : statusOf(now) === 'joined'
                  ? `${p.email} pozvánku mezitím přijal(a).`
                  : `Pozvánka pro ${p.email} čeká v jeho EZDraftu (Projekty → „Pozvánky“).`;
          });
          row.append(resend);
          if (opts.calls.mail) {
            const mail = btn('btn small', 'Napsat e-mail');
            mail.setAttribute('aria-label', `Napsat e-mail ${p.email}`);
            mail.title = 'Otevře váš poštovní program s připraveným textem – odešlete ho sami.';
            mail.addEventListener('click', async () => {
              try {
                await opts.calls.mail!(p.email);
              } catch {
                say.textContent = 'Poštovní program se nepodařilo otevřít. Napište kolegovi sami.';
              }
            });
            row.append(mail);
          }
        }
        const rm = btn('btn small', status === 'pending' ? 'Odvolat' : 'Odebrat');
        rm.setAttribute('aria-label', `${status === 'pending' ? 'Odvolat pozvánku' : 'Odebrat'} ${p.email}`);
        rm.addEventListener('click', async () => {
          if (await write((now) => withoutPerson(now, p.email))) showUndo(p, i);
        });
        row.append(rm);
      } else row.append(h('span', 'people-role-text muted', self ? `${ROLE_LABEL[p.role]} (vy)` : ROLE_LABEL[p.role]));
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
      // Checked again on the list as the server has it (someone may have added them, or filled the list).
      let late = null as string | null;
      const ok = await write((now) => {
        late = addError(now, email, opts.ownEmails);
        return late ? now : withPerson(now, email, role.value as PersonRole);
      });
      if (!ok) return;
      if (late) return void (say.textContent = late);
      input.value = '';
      input.focus();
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
              ? `${added === 1 ? 'Přidán 1 člověk' : added < 5 ? `Přidáni ${added} lidé` : `Přidáno ${added} lidí`}${over ? `, ${over} se nevešlo (nejvýš ${MAX_PEOPLE})` : ''}.`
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
        'Člověk dostane pozvánku: přihlásí se účtem s tímto e-mailem (přes Google, nebo e-mailem a heslem) a v Projektech ji v části „Pozvánky“ přijme, nebo odmítne. Projekt uvidí až po přijetí. E-mail se neposílá – dejte mu vědět (třeba tlačítkem „Napsat e-mail“).',
      ),
    );
  }
  render();
  if (opts.fresh) {
    const at = writes;
    opts.fresh.then(
      (now) => {
        if (busy || writes !== at || JSON.stringify(now) === JSON.stringify(list)) return;
        // The focus stays on the same control when it is still there (rows are drawn anew).
        const f = document.activeElement;
        const label = f && rows.contains(f) ? f.getAttribute('aria-label') : null;
        list = [...now];
        opts.changed?.(list);
        render();
        if (label) Array.from(rows.querySelectorAll<HTMLElement>('[aria-label]')).find((e) => e.getAttribute('aria-label') === label)?.focus();
      },
      () => undefined,
    );
  }
  return box;
}
