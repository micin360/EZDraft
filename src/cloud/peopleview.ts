/**
 * „Lidé“ in the sharing dialog (D-183): the people a shared project is shared with by e-mail and their
 * roles. The owner and a Správce add, change and remove them (with „Vrátit“ after a removal) and can bring
 * the people of another project at once; everybody else sees the list. Writes go through `calls.update`
 * (a Firestore transaction, firestore.ts: the change is made to the list as the server has it then, so
 * another Správce's change in between is kept) – tested with fakes in tests/account-dom-test.ts.
 * D-191: a person added is invited – each row says whether they wait („Čeká na přijetí“), accepted, or
 * declined („Odmítl(a) pozvánku“, „Pozvat znovu“); a waiting invitation is revoked („Odvolat“), sent again,
 * and „Napsat e-mail“ opens the inviter's mail program (nothing is sent by the app).
 * #588: the list follows the server while the dialog is open (`live`); until it is known nothing is claimed.
 */
import { announce, LiveLine } from '../announce';
import { stripInvisible } from '../shorttext';
import { firestoreErrText, unconfirmed } from './firestoreerrors';
import { AFTER_WRITE_MS, type NotKnown } from './linkview';
import { addError, MAX_PEOPLE, mergePeople, normEmail, PERSON_ROLES, reinvited, restorePerson, ROLE_HINT, ROLE_LABEL, STATUS_LABEL, statusOf, withoutPerson, withPerson, withRole, type Person, type PersonRole } from './people';
import { waitingIn } from './waiting';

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
  /** The people of one of them as the server has them now – read when they are really added (#588). */
  peopleOf?(id: string): Promise<Person[]>;
}

/** Where the list as the server has it comes to while the dialog is open (#588). */
export interface PeopleSink {
  show(now: Person[]): void;
  unknown(why: NotKnown): void;
}

export interface PeopleOpts {
  /** null = not known yet: nothing is listed (nor claimed empty) and nothing can be changed until it is (#588). */
  people: Person[] | null;
  /** The account may change the list (owner or Správce). */
  manage: boolean;
  /** The account's own e-mails (never added). */
  ownEmails: string[];
  calls: PeopleCalls;
  /** Gets the sink for the server's list: each one is shown as it comes (one that comes during a write a moment after it). */
  live?(sink: PeopleSink): void;
  /** A change failed after the dialog was closed – never only written into it (#597). */
  unseen?(message: string): void;
}

const NOT_READ = 'Seznam lidí teď není načtený ze serveru – změnit ho půjde, až se načte.';

const WHY: Record<NotKnown, string> = {
  loading: 'Zjišťuji, s kým je projekt sdílený…',
  offline: 'Seznam lidí teď nejde ověřit – jste offline, nebo server neodpovídá.',
  denied: 'Seznam lidí už nemůžete zobrazit ani změnit – vaše oprávnění k projektu se změnilo.',
  gone: 'Sdílení projektu mezitím skončilo.',
  error: 'Seznam lidí se nepodařilo načíst. Zavřete dialog a otevřete ho znovu.',
};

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
    : unconfirmed(e)
      ? 'Server změnu seznamu lidí včas nepotvrdil – než ji zopakujete, zkontrolujte, kdo v seznamu je.'
      : `Seznam lidí se nepodařilo uložit. ${firestoreErrText(e) ?? 'Jste připojení k internetu? Zkuste to znovu.'}`;
const CHECKING = 'Čekám na server…';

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
  let list = [...(opts.people ?? [])];
  /** The list was read (or written) at least once. */
  let known = opts.people !== null;
  /** … and it is the server's now (not offline, refused …): only then it can be changed. */
  let fresh = known;
  const own = new Set(opts.ownEmails.map(normEmail));
  const box = h('section', 'people');
  const head = h('h3');
  const rows = h('div', 'people-list');
  rows.setAttribute('role', 'list');
  const say = new LiveLine('acc-error', true);
  const undo = h('div', 'people-undo');
  undo.hidden = true;
  const state = h('p', 'muted small share-state');
  state.setAttribute('role', 'status');
  let busy = false;
  /** The server's list that came during a write: may be from before it, shown a moment after it (unless a newer comes). */
  let held: Person[] | null = null;
  let heldTimer = 0;

  const write = async (change: (now: Person[]) => Person[], resend?: string[]): Promise<boolean> => {
    if (busy) return false;
    if (!fresh) {
      render(); // a role just picked shows the stored one again
      say.textContent = NOT_READ;
      return false;
    }
    busy = true;
    // One held from the previous write is older than what this one writes – unless it fails.
    clearTimeout(heldTimer);
    const before = held;
    box.setAttribute('aria-busy', 'true');
    say.textContent = '';
    const done = waitingIn(state, 'Ukládám – čekám na server…');
    try {
      list = await opts.calls.update(change, resend);
      if (held === before) held = null;
      render();
      return true;
    } catch (e) {
      say.textContent = errText(e);
      if (!box.isConnected || box.closest('dialog')?.open === false) opts.unseen?.(`${say.textContent}\nKdo má přístup, vidíte v dialogu Sdílení.`);
      render(); // the select shows the stored role again
      return false;
    } finally {
      busy = false;
      done();
      box.removeAttribute('aria-busy');
      if (held) heldTimer = window.setTimeout(() => held && show(held), AFTER_WRITE_MS);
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
    // Never into the page once the dialog is closed (another account may be signed in, D-215).
    if (box.isConnected && box.closest('dialog')?.open !== false) announce(undo.textContent ?? '');
    undo.append(back);
    undo.hidden = false;
    back.focus();
  };

  /** The server's list (#588). */
  const show = (now: Person[]) => {
    if (busy) return void (held = now);
    clearTimeout(heldTimer);
    held = null;
    state.textContent = '';
    fresh = true;
    if (say.textContent === NOT_READ) say.textContent = '';
    if (known && JSON.stringify(now) === JSON.stringify(list)) return;
    known = true;
    list = [...now];
    render();
  };

  const unknown = (why: NotKnown) => {
    state.textContent = WHY[why];
    fresh = false;
    // One held from before the loss proves nothing any more.
    clearTimeout(heldTimer);
    held = null;
    // Not the account's to see any more: the last list isn't left there.
    if (known && (why === 'denied' || why === 'gone')) {
      known = false;
      render();
    }
  };

  /** Draws the rows anew; the focus stays where it was (same control, or its row's first one, or the heading). */
  const render = () => {
    const f = document.activeElement;
    const inRows = f && rows.contains(f) ? f : null;
    const label = inRows?.getAttribute('aria-label');
    const email = inRows?.closest('.people-row')?.querySelector('.people-email')?.textContent;
    draw();
    if (!inRows) return;
    const row = Array.from(rows.querySelectorAll<HTMLElement>('.people-row')).find((r) => r.querySelector('.people-email')?.textContent === email);
    const same = Array.from(row?.querySelectorAll<HTMLElement>('[aria-label]') ?? []);
    head.tabIndex = -1; // only now: a dialog would otherwise start on it
    (same.find((e) => e.getAttribute('aria-label') === label) ?? same[0] ?? head).focus();
  };

  const draw = () => {
    head.textContent = known ? `Lidé (${list.length})` : 'Lidé';
    rows.replaceChildren();
    if (!known) return;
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
          const to = sel.value as PersonRole; // as chosen now, not when the server answers
          const ok = await write((now) => {
            gone = !now.some((q) => q.email === p.email);
            return withRole(now, p.email, to);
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
      const typed = input.value;
      const email = normEmail(typed);
      const as = role.value as PersonRole; // as chosen now, not when the server answers
      if (!fresh) return void (await write((now) => now)); // says why
      const why = addError(list, email, opts.ownEmails);
      if (why) {
        say.textContent = why;
        return input.focus();
      }
      // Checked again on the list as the server has it (someone may have added them, or filled the list).
      let late = null as string | null;
      const ok = await write((now) => {
        late = addError(now, email, opts.ownEmails);
        return late ? now : withPerson(now, email, as);
      });
      if (!ok) return;
      if (late) return void (say.textContent = late);
      if (input.value !== typed) return; // the next e-mail is being written already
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
  box.append(say.el, state, rows, undo);

  if (opts.manage) {
    const from = btn('btn-link', 'Přidat lidi z jiného projektu…');
    const pick = h('div', 'people-from');
    pick.hidden = true;
    from.addEventListener('click', async () => {
      from.disabled = true;
      const done = waitingIn(state, CHECKING);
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
            // Their people now, not when the list of projects was read (#588).
            let from: Person[];
            go.disabled = true;
            const read = waitingIn(state, CHECKING);
            try {
              from = opts.calls.peopleOf ? await opts.calls.peopleOf(src.id) : src.people;
            } catch (e) {
              say.textContent = `Lidi z toho projektu se nepodařilo načíst. ${firestoreErrText(e) ?? 'Zkuste to znovu.'}`;
              return;
            } finally {
              read();
              go.disabled = false;
            }
            if (!from.length) return void (say.textContent = 'Ten projekt už žádné lidi nemá.');
            const ok = await write((now) => {
              const m = mergePeople(now, from, opts.ownEmails);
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
      } catch (e) {
        say.textContent = `Seznam projektů se nepodařilo načíst. ${firestoreErrText(e) ?? 'Zkuste to znovu.'}`;
      } finally {
        done();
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
  opts.live?.({ show, unknown });
  return box;
}
