/**
 * Account dialogs (D-183): sign in with Google or with e-mail and password, create an account (with the
 * password strength meter; it works after the link in the e-mail), forgotten password, changing the password. Drawn into the
 * cloud dialog of CloudController (`host.open`); the calls are injected so tests run without Firebase
 * (tests/account-dom-test.ts).
 */
import { LiveLine } from '../announce';
import type { CloudUser } from './auth';
import { authErrorText, codeOf, OtherAccountError } from './autherrors';
import { lengthError, MIN_PASSWORD, type Strength } from './password';
import { isEmail, normEmail } from './people';

export interface AccountCalls {
  /** `was`: the signed-in account the dialog told of (null = nobody); another one is not replaced (OtherAccountError, D-232). `still`: false = given up meanwhile. */
  signInEmail(email: string, password: string, was: string | null, still: () => boolean): Promise<CloudUser>;
  /** Always the same answer (never tells whether the address has an account); the account works after the link. */
  signUpEmail(email: string, password: string, name: string): Promise<void>;
  resetPassword(email: string): Promise<void>;
  /** The verification link again (only with the account's password); false = verified already, nothing sent. */
  resendVerification(email: string, password: string): Promise<boolean>;
  /** `uid`: the account the dialog was opened for. */
  changePassword(current: string, next: string, uid: string): Promise<void>;
  strength(password: string, inputs: string[]): Promise<Strength>;
}

export interface AccountHost {
  /** Shows the dialog with the form `build` fills. */
  open(build: (form: HTMLFormElement) => void): void;
  close(): void;
  /** Says what was done when another dialog is shown by then. */
  say(text: string): void;
  /** The account signed in now; `watch`: `f` runs when it changes while this form is shown (also in another window: from now on it is looked for). */
  account(): { uid: string; email: string } | null;
  watch(f: () => void): void;
  /** „Pokračovat přes Google“ (the Google sign-in as before); `was`: the signed-in account the dialog told of (null = nobody). */
  google(was: string | null): void;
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
    /** The account the user was told of: the only one a sign-in here replaces. */
    let known: string | null = null;
    const g = btn('btn acc-google', 'Pokračovat přes Google');
    if (mode !== 'reset') {
      g.addEventListener('click', () => {
        host.close();
        host.google(known);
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
    const err = new LiveLine('acc-error', true);
    // Who is signed in although this dialog is open: signed in from another window meanwhile (D-232).
    const who = new LiveLine('acc-who', true);
    if (mode !== 'reset') f.append(who.el);
    f.append(err.el);
    const tell = (now: { uid: string; email: string } | null, later = true) => {
      known = now?.uid ?? null;
      who.textContent = now ? `${later ? 'Mezitím se přihlásil' : 'Teď je přihlášený'} účet ${now.email}. ${mode === 'signup' ? 'Založením nového účtu se neodhlásí, přihlášením přes Google ho nahradíte.' : 'Přihlášením ho nahradíte.'}` : '';
    };
    const shown = () => f.isConnected && !!f.closest('dialog')?.open;
    const changed = () => {
      if (!shown() || (mode === 'signin' && go.disabled)) return; // signing in: told with its result
      const now = host.account();
      if ((now?.uid ?? null) === known) return;
      const typed = normEmail(mail.input.value);
      // Nothing begun here, or this very account (the same dialog in two windows): done.
      if (now && mode === 'signin' && (!typed || typed === normEmail(now.email))) return host.close();
      tell(now);
    };
    if (mode !== 'reset') {
      tell(host.account(), false);
      host.watch(changed);
    }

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
      go.disabled = g.disabled = true;
      f.setAttribute('aria-busy', 'true');
      let again = false;
      try {
        if (mode === 'reset') {
          await calls.resetPassword(address);
          if (f.isConnected) showSent(host, calls, address);
          else host.say(sentText(address));
        } else if (mode === 'signup') {
          await calls.signUpEmail(address, pass!.input.value, name?.input.value ?? '');
          if (f.isConnected) checkMail(host, calls, address);
          else host.say(mailText(address));
        } else {
          const u = await calls.signInEmail(address, pass!.input.value, known, shown);
          await host.signedIn(u);
          if (shown()) host.close();
        }
      } catch (x) {
        // The answer may have been lost after the account was created: never told as a failure.
        const unsure = mode === 'signup' && codeOf(x) === 'auth/network-request-failed';
        const text = unsure ? 'Server neodpověděl, takže nevíme, jestli účet vznikl. Až budete online, zkuste se s tímto e-mailem a heslem přihlásit. Když to nepůjde, založte účet znovu.' : authErrorText(x);
        fail(text);
        if (unsure && !shown()) host.say(text);
        if (x instanceof OtherAccountError) {
          if (shown()) {
            tell(x.account);
            host.watch(changed);
          }
        } else again = true;
        // Signed in with the right password, e-mail not verified yet: the link may be sent again.
        if (codeOf(x) === 'app/unverified' && pass) offerResend(err, calls, address, () => pass.input.value, (text) => (shown() ? (err.textContent = text) : host.say(text)));
      } finally {
        go.disabled = g.disabled = false;
        f.removeAttribute('aria-busy');
        if (again) changed(); // an account signed in while this one was refused
      }
    });
    setTimeout(() => (name?.input ?? (mail.input.value && pass ? pass.input : mail.input)).focus());
  });
}

const sentText = (email: string) => `Pokud k adrese ${email} existuje účet, poslali jsme na ni odkaz na nové heslo. Zkontrolujte i složku se spamem. Po nastavení nového hesla se přihlaste.`;
const mailText = (email: string) => `Na adresu ${email} jsme poslali e-mail s odkazem. Otevřete ho (podívejte se i do složky se spamem) a pak se tady přihlaste.`;

function showSent(host: AccountHost, calls: AccountCalls, email: string) {
  host.open((f) => {
    f.append(
      h('h2', '', 'Odkaz je na cestě'),
      h('p', '', sentText(email)),
    );
    const actions = h('div', 'dlg-actions');
    const back = btn('btn primary', 'Přihlásit se');
    back.addEventListener('click', () => signInDialog(host, calls, 'signin', email));
    actions.append(back);
    f.append(actions);
    setTimeout(() => back.focus());
  });
}

/** „Poslat odkaz znovu“ under the message of a sign-in refused for an unverified e-mail. */
function offerResend(err: LiveLine, calls: AccountCalls, email: string, password: () => string, done: (text: string) => void) {
  const again = btn('btn small', 'Poslat odkaz znovu');
  again.addEventListener('click', async () => {
    again.disabled = true;
    try {
      const sent = await calls.resendVerification(email, password());
      done(!sent ? 'E-mail už je ověřený. Přihlaste se.' : `Odkaz jsme poslali znovu na ${email}. Zkontrolujte i složku se spamem, otevřete ho a pak se přihlaste.`);
    } catch (e) {
      // The answer may have been lost after the link was sent.
      done(codeOf(e) === 'auth/network-request-failed' ? 'Server neodpověděl, takže nevíme, jestli odkaz odešel. Zkontrolujte e-mail. Když nepřijde, zkuste se přihlásit znovu a nechte si ho poslat.' : authErrorText(e));
    }
  });
  err.el.append(' ', again);
}

/**
 * After „Vytvořit účet“: one page whatever happened (owner's decision 2026-12-22) – a new account got the
 * verification link, an address with an account got the link to a new password.
 */
function checkMail(host: AccountHost, calls: AccountCalls, email: string) {
  host.open((f) => {
    f.append(
      h('h2', '', 'Zkontrolujte e-mail'),
      h('p', '', mailText(email)),
      h('p', 'muted small', `Účet začne fungovat po ověření e-mailu.${host.account() ? '' : ' Do té doby můžete pracovat lokálně jako bez přihlášení.'}`),
    );
    const actions = h('div', 'dlg-actions');
    const later = btn('btn', 'Zavřít');
    later.addEventListener('click', () => host.close());
    const back = btn('btn primary', 'Přihlásit se');
    back.addEventListener('click', () => signInDialog(host, calls, 'signin', email));
    actions.append(later, back);
    f.append(actions);
    setTimeout(() => back.focus());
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
    const err = new LiveLine('acc-error', true);
    f.append(err.el);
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
        await calls.changePassword(cur.input.value, next.input.value, user.uid);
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
