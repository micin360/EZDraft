/**
 * EZDraft's own page for the links in Firebase's e-mails (D-183, owner's decision 2026-12-22: back to
 * EZDraft, not Firebase's default page): verifying the e-mail of a new account and setting a new password.
 *
 * The page's address is input from anyone: only the kind of action (`mode`) and Firebase's action code
 * (`oobCode`) are taken from it, both checked by their form; everything else (apiKey, continueUrl, lang, …)
 * is ignored – the page uses its own build's Firebase project, so a code of another project is simply
 * invalid there. The code is checked and used by Firebase; an invalid, expired or used one ends with a
 * clear message and changes nothing. Afterwards the page offers to open the desktop app (`aidraft://open`,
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
  /** Verifies the e-mail with the code (Firebase applyActionCode). */
  verifyEmail(code: string): Promise<void>;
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
  if (action.mode === 'verifyEmail') {
    show('Ověřuji e-mail…');
    try {
      await calls.verifyEmail(action.code);
    } catch (e) {
      show('E-mail se nepodařilo ověřit', h('p', 'acc-error', actionErrorText(e)));
      return;
    }
    show('E-mail je ověřený', ...nextSteps('Účet je připravený. Přihlaste se v EZDraftu e-mailem a heslem.'));
    return;
  }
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
  const label = h('label', 'acc-field', 'Nové heslo');
  const input = h('input');
  input.type = 'password';
  input.name = 'password';
  input.autocomplete = 'new-password';
  input.required = true;
  label.append(input);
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
        if (['auth/invalid-action-code', 'auth/expired-action-code', 'auth/user-not-found', 'auth/user-disabled'].includes(codeOf(x))) {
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
