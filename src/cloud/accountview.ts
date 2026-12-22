/**
 * Account dialogs (D-183): sign in with Google or with e-mail and password, create an account (with the
 * password strength meter), forgotten password, verifying the e-mail, changing the password. Drawn into the
 * cloud dialog of CloudController (`host.open`); the calls are injected so tests run without Firebase
 * (tests/account-dom-test.ts).
 */
import type { CloudUser } from './auth';
import { authErrorText } from './autherrors';
import { lengthError, MIN_PASSWORD, type Strength } from './password';
import { isEmail, normEmail } from './people';

export interface AccountCalls {
  signInEmail(email: string, password: string): Promise<CloudUser>;
  signUpEmail(email: string, password: string, name: string): Promise<{ user: CloudUser; sent: boolean }>;
  resetPassword(email: string): Promise<void>;
  resendVerification(): Promise<void>;
  refreshAccount(): Promise<CloudUser | null>;
  changePassword(current: string, next: string): Promise<void>;
  strength(password: string, inputs: string[]): Promise<Strength>;
}

export interface AccountHost {
  /** Shows the dialog with the form `build` fills. */
  open(build: (form: HTMLFormElement) => void): void;
  close(): void;
  /** „Pokračovat přes Google“ (the Google sign-in as before). */
  google(): void;
  /** Signed in (or the account read again): the app takes the account. */
  signedIn(u: CloudUser): void | Promise<void>;
}

type Mode = 'signin' | 'signup' | 'reset';

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, type: 'button' | 'submit' = 'button'): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = type;
  return b;
}

function field(label: string, type: string, autocomplete: string, name: string): { wrap: HTMLLabelElement; input: HTMLInputElement } {
  const wrap = h('label', 'acc-field', label);
  const input = h('input');
  input.type = type;
  input.name = name;
  input.autocomplete = autocomplete as AutoFill;
  input.spellcheck = false;
  if (type === 'email') input.inputMode = 'email';
  wrap.append(input);
  return { wrap, input };
}

/** „Zobrazit heslo“ for the password fields given. */
function showToggle(inputs: HTMLInputElement[]): HTMLLabelElement {
  const l = h('label', 'check acc-show');
  const c = h('input');
  c.type = 'checkbox';
  c.addEventListener('change', () => inputs.forEach((i) => (i.type = c.checked ? 'text' : 'password')));
  l.append(c, document.createTextNode(' Zobrazit heslo'));
  return l;
}

const STRENGTH_CLASS = ['s0', 's1', 's2', 's3', 's4'];

/**
 * The strength meter under a new password: 4 segments, the label and the advice (computed on the device –
 * the password goes nowhere). A weak password may still be used (owner's decision 2026-12-22); the length
 * minimum is the only hard rule.
 */
export function strengthMeter(input: HTMLInputElement, inputs: () => string[], calls: Pick<AccountCalls, 'strength'>): HTMLElement {
  const box = h('div', 'pw-meter');
  const bar = h('div', 'pw-bar');
  bar.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 4; i++) bar.append(h('span'));
  const text = h('div', 'pw-text muted small');
  text.setAttribute('aria-live', 'polite');
  text.textContent = `Aspoň ${MIN_PASSWORD} znaků. Delší heslo z několika slov je nejbezpečnější.`;
  box.append(bar, text);
  let seq = 0;
  let timer = 0;
  const update = async () => {
    const pw = input.value;
    const mine = ++seq;
    box.classList.remove(...STRENGTH_CLASS);
    if (!pw) {
      box.dataset.score = '';
      text.textContent = `Aspoň ${MIN_PASSWORD} znaků. Delší heslo z několika slov je nejbezpečnější.`;
      return;
    }
    let s: Strength;
    try {
      s = await calls.strength(pw, inputs());
    } catch {
      return; // the meter could not load (offline first start): the length rule still holds
    }
    if (mine !== seq) return; // typed on meanwhile
    box.classList.add(STRENGTH_CLASS[s.score]);
    box.dataset.score = String(s.score);
    const short = lengthError(pw);
    text.textContent = [`Síla hesla: ${s.label}.`, short ?? s.advice].filter(Boolean).join(' ');
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void update(), 120);
  });
  return box;
}

/** Sign in / create an account / forgotten password – one dialog, switched by links. */
export function signInDialog(host: AccountHost, calls: AccountCalls, mode: Mode = 'signin', email = ''): void {
  host.open((f) => {
    f.classList.add('acc-form');
    const title = mode === 'signup' ? 'Vytvořit účet' : mode === 'reset' ? 'Zapomenuté heslo' : 'Přihlásit se';
    f.append(h('h2', '', title));
    if (mode !== 'reset') {
      const g = btn('btn acc-google', 'Pokračovat přes Google');
      g.addEventListener('click', () => {
        host.close();
        host.google();
      });
      f.append(g, h('div', 'acc-or muted small', 'nebo e-mailem'));
    }
    const name = mode === 'signup' ? field('Jméno (uvidí ho kolegové)', 'text', 'name', 'name') : null;
    const mail = field('E-mail', 'email', 'email', 'email');
    mail.input.value = email;
    const pass = mode === 'reset' ? null : field('Heslo', 'password', mode === 'signup' ? 'new-password' : 'current-password', 'password');
    if (name) f.append(name.wrap);
    f.append(mail.wrap);
    if (pass) {
      f.append(pass.wrap);
      if (mode === 'signup') f.append(strengthMeter(pass.input, () => [mail.input.value, name?.input.value ?? ''], calls));
      f.append(showToggle([pass.input]));
    }
    if (mode === 'reset') f.append(h('p', 'muted small', 'Pošleme vám odkaz, přes který si nastavíte nové heslo.'));
    const err = h('p', 'acc-error');
    err.setAttribute('role', 'alert');
    f.append(err);

    const links = h('div', 'acc-links');
    const to = (m: Mode, label: string) => {
      const b = btn('btn-link', label);
      b.addEventListener('click', () => signInDialog(host, calls, m, mail.input.value));
      links.append(b);
    };
    if (mode === 'signin') {
      to('reset', 'Zapomenuté heslo?');
      to('signup', 'Nemáte účet? Vytvořit účet');
    } else to('signin', 'Máte účet? Přihlásit se');
    f.append(links);

    const actions = h('div', 'dlg-actions');
    const cancel = btn('btn', 'Zrušit');
    cancel.addEventListener('click', () => host.close());
    const go = btn('btn primary', mode === 'signup' ? 'Vytvořit účet' : mode === 'reset' ? 'Poslat odkaz' : 'Přihlásit se', 'submit');
    actions.append(cancel, go);
    f.append(actions);

    const fail = (text: string, focus?: HTMLInputElement) => {
      err.textContent = text;
      focus?.focus();
    };
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      err.textContent = '';
      const address = normEmail(mail.input.value);
      if (!isEmail(address)) return fail('Napište platnou e-mailovou adresu.', mail.input);
      if (pass && !pass.input.value) return fail('Napište heslo.', pass.input);
      if (mode === 'signup' && pass) {
        const short = lengthError(pass.input.value);
        if (short) return fail(short, pass.input);
      }
      go.disabled = true;
      f.setAttribute('aria-busy', 'true');
      try {
        if (mode === 'reset') {
          await calls.resetPassword(address);
          showSent(host, calls, address);
        } else if (mode === 'signup') {
          const r = await calls.signUpEmail(address, pass!.input.value, name?.input.value ?? '');
          await host.signedIn(r.user);
          verifyDialog(host, calls, r.user, r.sent);
        } else {
          const u = await calls.signInEmail(address, pass!.input.value);
          await host.signedIn(u);
          host.close();
        }
      } catch (x) {
        fail(authErrorText(x));
      } finally {
        go.disabled = false;
        f.removeAttribute('aria-busy');
      }
    });
    setTimeout(() => (name?.input ?? (mail.input.value && pass ? pass.input : mail.input)).focus());
  });
}

function showSent(host: AccountHost, calls: AccountCalls, email: string) {
  host.open((f) => {
    f.append(
      h('h2', '', 'Odkaz je na cestě'),
      h('p', '', `Pokud k adrese ${email} existuje účet, poslali jsme na ni odkaz na nové heslo. Zkontrolujte i složku se spamem. Po nastavení nového hesla se přihlaste.`),
    );
    const actions = h('div', 'dlg-actions');
    const back = btn('btn primary', 'Přihlásit se');
    back.addEventListener('click', () => signInDialog(host, calls, 'signin', email));
    actions.append(back);
    f.append(actions);
    setTimeout(() => back.focus());
  });
}

/**
 * Verifying the e-mail: needed only to open projects shared with the e-mail (owner's decision 2026-12-22).
 * `sent`: the link was just sent (true), sending it failed (false), nothing was sent now (null – opened
 * from the account menu later).
 */
export function verifyDialog(host: AccountHost, calls: AccountCalls, user: CloudUser, sent: boolean | null = true): void {
  host.open((f) => {
    f.append(h('h2', '', 'Ověřte svůj e-mail'));
    f.append(
      h(
        'p',
        '',
        sent === null
          ? `Otevřete ověřovací odkaz, který přišel na ${user.email}, a pak klikněte na „Už jsem ověřil“. E-mail nepřišel? Klikněte na „Poslat znovu“.`
          : sent
          ? `Na adresu ${user.email} jsme poslali ověřovací odkaz. Otevřete ho a pak klikněte na „Už jsem ověřil“.`
          : `Ověřovací e-mail se nepodařilo poslat na ${user.email}. Zkuste „Poslat znovu“.`,
      ),
      h('p', 'muted small', 'Účet funguje hned. Ověřený e-mail je potřeba jen pro projekty, které s vámi někdo sdílí podle e-mailu.'),
    );
    const say = h('p', 'acc-error');
    say.setAttribute('role', 'alert');
    f.append(say);
    const actions = h('div', 'dlg-actions');
    const later = btn('btn', 'Později');
    later.addEventListener('click', () => host.close());
    const again = btn('btn', 'Poslat znovu');
    again.addEventListener('click', async () => {
      again.disabled = true;
      try {
        await calls.resendVerification();
        say.textContent = 'Odesláno. Zkontrolujte i složku se spamem.';
      } catch (e) {
        say.textContent = authErrorText(e);
      } finally {
        again.disabled = false;
      }
    });
    const done = btn('btn primary', 'Už jsem ověřil');
    done.addEventListener('click', async () => {
      done.disabled = true;
      try {
        const u = await calls.refreshAccount();
        if (u) await host.signedIn(u);
        if (u?.verified) {
          host.close();
          return;
        }
        say.textContent = 'E-mail zatím není ověřený. Otevřete odkaz z e-mailu (i ve spamu) a zkuste to znovu.';
      } catch (e) {
        say.textContent = authErrorText(e);
      } finally {
        done.disabled = false;
      }
    });
    actions.append(later, h('span', 'spacer'), again, done);
    f.append(actions);
    setTimeout(() => done.focus());
  });
}

/** A new password for an e-mail + password account (the current one checked first). */
export function changePasswordDialog(host: AccountHost, calls: AccountCalls, user: CloudUser): void {
  host.open((f) => {
    f.classList.add('acc-form');
    f.append(h('h2', '', 'Změnit heslo'));
    const cur = field('Současné heslo', 'password', 'current-password', 'current');
    const next = field('Nové heslo', 'password', 'new-password', 'next');
    f.append(cur.wrap, next.wrap, strengthMeter(next.input, () => [user.email, user.name], calls), showToggle([cur.input, next.input]));
    const err = h('p', 'acc-error');
    err.setAttribute('role', 'alert');
    f.append(err);
    const actions = h('div', 'dlg-actions');
    const cancel = btn('btn', 'Zrušit');
    cancel.addEventListener('click', () => host.close());
    const go = btn('btn primary', 'Změnit heslo', 'submit');
    actions.append(cancel, go);
    f.append(actions);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      err.textContent = '';
      if (!cur.input.value) {
        err.textContent = 'Napište současné heslo.';
        return cur.input.focus();
      }
      const short = lengthError(next.input.value);
      if (short) {
        err.textContent = short;
        return next.input.focus();
      }
      go.disabled = true;
      try {
        await calls.changePassword(cur.input.value, next.input.value);
        host.open((d) => {
          d.append(h('h2', '', 'Heslo je změněné'), h('p', '', 'Příště se přihlaste novým heslem.'));
          const a = h('div', 'dlg-actions');
          const ok = btn('btn primary', 'Hotovo');
          ok.addEventListener('click', () => host.close());
          a.append(ok);
          d.append(a);
          setTimeout(() => ok.focus());
        });
      } catch (x) {
        const t = authErrorText(x);
        // A wrong current password comes as a wrong e-mail or password: said precisely here.
        err.textContent = t === 'Nesprávný e-mail nebo heslo.' ? 'Současné heslo není správné.' : t;
      } finally {
        go.disabled = false;
      }
    });
    setTimeout(() => cur.input.focus());
  });
}
