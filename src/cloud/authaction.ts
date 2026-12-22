/**
 * EZDraft's own page for the links in Firebase's e-mails (D-183, owner's decision 2026-12-22: back to
 * EZDraft, not Firebase's default page): verifying the e-mail of a new account and setting a new password.
 *
 * The page's address is input from anyone: only the kind of action (`mode`) and Firebase's action code
 * (`oobCode`) are taken from it, both checked by their form; everything else (apiKey, continueUrl, lang, …)
 * is ignored – the page uses its own build's Firebase project, so a code of another project is simply
 * invalid there. The code is checked and used by Firebase; an invalid, expired or used one ends with a
 * clear message and changes nothing.
 *
 * Verifying needs the account's password (G4, 2026-12-22): anyone may create an account on someone else's
 * address with their own password; were the e-mail verified by merely opening the link (by its owner, or
 * a mail scanner following links), that stranger would hold a verified account with the address – and
 * every project shared with it. So the page does nothing on opening: it shows the address and verifies
 * only after the password of the account is given (signed in for it, in memory only, and out again). Afterwards the page offers to open the desktop app (`aidraft://open`,
 * a link carrying nothing) and says what to do on another computer – never a dead end.
 *
 * The calls are injected (src/authpage.ts gives Firebase's), so tests run without Firebase
 * (tests/authaction-dom-test.ts).
 */
import { codeOf } from './autherrors';
import { lengthError, type Strength } from './password';
import { strengthMeter } from './accountview';

export type ActionMode = 'verifyEmail' | 'resetPassword';

export interface Action {
  mode: ActionMode;
  code: string;
}

export interface ActionCalls {
  /** The e-mail a verification code is for (Firebase checkActionCode; a code of another kind is invalid). */
  checkVerify(code: string): Promise<string>;
  /** Verifies the e-mail with the code – only for whoever signs in with the account's password. */
  verifyEmail(code: string, email: string, password: string): Promise<void>;
  /** The account's e-mail for a valid password-reset code (Firebase verifyPasswordResetCode). */
  checkReset(code: string): Promise<string>;
  /** Sets the new password (Firebase confirmPasswordReset). */
  confirmReset(code: string, password: string): Promise<void>;
  strength(password: string, inputs: string[]): Promise<Strength>;
}

/** Opens the desktop app (nothing in it: the app reads nothing from the link). */
export const APP_LINK = 'aidraft://open';

/** Firebase's action codes: URL-safe characters only, of a sane length. */
const CODE_RE = /^[A-Za-z0-9_-]{10,300}$/;

/** The action from the page's query string – null when it is not one this page does. */
export function readAction(search: string): Action | null {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    return null;
  }
  const modes = q.getAll('mode');
  const codes = q.getAll('oobCode');
  // Exactly one of each: a repeated parameter could be read differently by someone else.
  if (modes.length !== 1 || codes.length !== 1) return null;
  const [mode] = modes;
  const [code] = codes;
  if (mode !== 'verifyEmail' && mode !== 'resetPassword') return null;
  if (!CODE_RE.test(code)) return null;
  return { mode, code };
}

/** Czech text of a failed action; never tells more than „the link does not work“. */
export function actionErrorText(e: unknown): string {
  switch (codeOf(e)) {
    case 'auth/invalid-action-code':
    case 'auth/expired-action-code':
    case 'auth/user-not-found':
    case 'auth/user-disabled':
      return 'Tento odkaz už neplatí – vypršel, už byl použitý, nebo není celý. Požádejte o nový v EZDraftu: „Přihlásit se“ → „Poslat odkaz znovu“, nebo „Zapomenuté heslo?“.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/invalid-login-credentials':
      return 'Heslo nesouhlasí. Zadejte heslo, které jste při vytváření účtu zvolili. Účet jste nezakládali? Odkaz ignorujte – bez hesla se nic neověří.';
    case 'auth/weak-password':
      return 'Heslo je příliš slabé. Zvolte delší.';
    case 'auth/network-request-failed':
      return 'Bez připojení k internetu to nejde. Připojte se a zkuste to znovu.';
    case 'auth/too-many-requests':
      return 'Příliš mnoho pokusů. Zkuste to za chvíli.';
    default:
      return 'Nepodařilo se to. Zkuste odkaz otevřít znovu, nebo požádejte o nový v EZDraftu.';
  }
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** What to do next: open the app here, or sign in on the computer where it is. */
function nextSteps(done: string): HTMLElement[] {
  const open = h('a', 'btn primary', 'Otevřít EZDraft');
  open.href = APP_LINK;
  const actions = h('div', 'dlg-actions auth-actions');
  actions.append(open);
  return [
    h('p', '', done),
    actions,
    h('p', 'muted small', 'Nic se neotevřelo, nebo jste na jiném počítači? Spusťte EZDraft na počítači, kde ho používáte, a přihlaste se e-mailem a heslem. Tuto stránku pak můžete zavřít.'),
  ];
}

/** One password field (the account's or a new one). */
function passwordField(label: string, autocomplete: 'current-password' | 'new-password'): { label: HTMLLabelElement; input: HTMLInputElement } {
  const wrap = h('label', 'acc-field', label);
  const input = h('input');
  input.type = 'password';
  input.name = 'password';
  input.autocomplete = autocomplete;
  input.required = true;
  wrap.append(input);
  return { label: wrap, input };
}

const STALE = ['auth/invalid-action-code', 'auth/expired-action-code', 'auth/user-not-found', 'auth/user-disabled'];

/** Verifying the e-mail: the address shown, nothing done until the account's password is given. */
async function verifyPage(code: string, show: (title: string, ...parts: HTMLElement[]) => void, calls: ActionCalls): Promise<void> {
  show('Kontroluji odkaz…');
  let email: string;
  try {
    email = await calls.checkVerify(code);
  } catch (e) {
    show('E-mail se nepodařilo ověřit', h('p', 'acc-error', actionErrorText(e)));
    return;
  }
  const form = h('form', 'acc-form');
  form.noValidate = true;
  const { label, input } = passwordField('Heslo k účtu', 'current-password');
  const err = h('p', 'acc-error');
  err.setAttribute('role', 'alert');
  const go = h('button', 'btn primary', 'Ověřit e-mail');
  go.type = 'submit';
  const actions = h('div', 'dlg-actions');
  actions.append(go);
  form.append(
    h('p', '', `Ověření e-mailu ${email} pro účet EZDraftu. Zadejte heslo, které jste při vytváření účtu zvolili.`),
    label,
    err,
    actions,
    h('p', 'muted small', 'Účet jste nezakládali? Odkaz ignorujte – bez hesla se nic neověří a nic se nezmění.'),
  );
  show('Ověřit e-mail', form);
  setTimeout(() => input.focus());
  await new Promise<void>((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      if (!input.value) {
        err.textContent = 'Napište heslo.';
        return input.focus();
      }
      go.disabled = true;
      err.textContent = '';
      try {
        await calls.verifyEmail(code, email, input.value);
      } catch (x) {
        go.disabled = false;
        if (STALE.includes(codeOf(x))) {
          show('E-mail se nepodařilo ověřit', h('p', 'acc-error', actionErrorText(x)));
          return resolve();
        }
        err.textContent = actionErrorText(x);
        input.value = '';
        return input.focus();
      }
      input.value = '';
      show('E-mail je ověřený', ...nextSteps('Účet je připravený. Přihlaste se v EZDraftu e-mailem a heslem.'));
      resolve();
    });
  });
}

/** Renders the page for `search` into `root`. Resolves when the page shows its result (tests wait for it). */
export async function renderAction(root: HTMLElement, search: string, calls: ActionCalls): Promise<void> {
  const box = h('main', 'auth-page');
  box.setAttribute('aria-live', 'polite');
  root.replaceChildren(box);
  const show = (title: string, ...parts: HTMLElement[]) => {
    box.replaceChildren(h('h1', '', title), ...parts);
  };
  const action = readAction(search);
  if (!action) {
    show('Odkaz nefunguje', h('p', '', 'Tento odkaz není celý nebo nepatří EZDraftu. Otevřete odkaz z e-mailu znovu – celý, nebo požádejte o nový v EZDraftu.'));
    return;
  }
  if (action.mode === 'verifyEmail') return verifyPage(action.code, show, calls);
  // A new password: the code checked first, then the form.
  show('Kontroluji odkaz…');
  let email: string;
  try {
    email = await calls.checkReset(action.code);
  } catch (e) {
    show('Odkaz nefunguje', h('p', 'acc-error', actionErrorText(e)));
    return;
  }
  const form = h('form', 'acc-form');
  form.noValidate = true;
  const { label, input } = passwordField('Nové heslo', 'new-password');
  const err = h('p', 'acc-error');
  err.setAttribute('role', 'alert');
  const go = h('button', 'btn primary', 'Nastavit heslo');
  go.type = 'submit';
  const actions = h('div', 'dlg-actions');
  actions.append(go);
  form.append(h('p', '', `Nové heslo pro ${email}.`), label, strengthMeter(input, () => [email], calls), err, actions);
  show('Nové heslo', form);
  setTimeout(() => input.focus());
  await new Promise<void>((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      const short = lengthError(input.value);
      if (short) {
        err.textContent = short;
        return input.focus();
      }
      go.disabled = true;
      err.textContent = '';
      try {
        await calls.confirmReset(action.code, input.value);
      } catch (x) {
        err.textContent = actionErrorText(x);
        go.disabled = false;
        // A code that stopped working: nothing more to try here.
        if (STALE.includes(codeOf(x))) {
          show('Heslo se nepodařilo změnit', h('p', 'acc-error', actionErrorText(x)));
          resolve();
        }
        return;
      }
      input.value = '';
      show('Heslo je změněné', ...nextSteps('Přihlaste se v EZDraftu e-mailem a novým heslem.'));
      resolve();
    });
  });
}
