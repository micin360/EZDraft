// D-183: EZDraft's page for the links in Firebase's e-mails (auth.html, src/cloud/authaction.ts) – the link
// is input from anyone: only the kind of action and the action code are taken, checked by Firebase; an
// invalid, foreign or used link ends with a clear message and changes nothing; never a dead end.
import { settle } from './dom-setup';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const { readAction, renderAction, actionErrorText, APP_LINK } = await import('../src/cloud/authaction');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const CODE = 'AbCdEf_0123456789-xyz';
// ---- the address: only `mode` and `oobCode`
eq('readAction: verify / reset', [readAction(`?mode=verifyEmail&oobCode=${CODE}`), readAction(`?mode=resetPassword&oobCode=${CODE}`)], [{ mode: 'verifyEmail', code: CODE }, { mode: 'resetPassword', code: CODE }]);
eq('readAction: everything else ignored (apiKey, continueUrl, lang)', readAction(`?mode=verifyEmail&oobCode=${CODE}&apiKey=ATTACKER&continueUrl=https%3A%2F%2Fevil.example&lang=en`), { mode: 'verifyEmail', code: CODE });
eq('readAction: not ours – other modes (recoverEmail, signIn, verifyAndChangeEmail), nothing, junk', [
  readAction(`?mode=recoverEmail&oobCode=${CODE}`),
  readAction(`?mode=signIn&oobCode=${CODE}`),
  readAction(`?mode=verifyAndChangeEmail&oobCode=${CODE}`),
  readAction(''),
  readAction('?mode=verifyEmail'),
  readAction(`?oobCode=${CODE}`),
], [null, null, null, null, null, null]);
eq('readAction: a code of another form (script, path, too short, too long)', [
  readAction('?mode=verifyEmail&oobCode=%3Cscript%3E'),
  readAction('?mode=verifyEmail&oobCode=..%2F..%2Fx1234567890'),
  readAction('?mode=verifyEmail&oobCode=short'),
  readAction(`?mode=verifyEmail&oobCode=${'a'.repeat(301)}`),
], [null, null, null, null]);
eq('readAction: a repeated parameter is refused (read differently elsewhere)', [readAction(`?mode=verifyEmail&mode=resetPassword&oobCode=${CODE}`), readAction(`?mode=verifyEmail&oobCode=${CODE}&oobCode=x${CODE}`)], [null, null]);

// ---- the page with fake Firebase calls
const root = document.createElement('div');
document.body.append(root);
const log: string[] = [];
/** Firebase as the tests need it: CODE valid once; USED already used; anything else foreign / invalid. */
let used = new Set<string>();
const calls = {
  verifyEmail: async (c: string) => {
    log.push(`verify ${c}`);
    if (c !== CODE || used.has(c)) throw { code: 'auth/invalid-action-code' };
    used.add(c);
  },
  checkReset: async (c: string) => {
    log.push(`check ${c}`);
    if (c === 'Expired_0123456789') throw { code: 'auth/expired-action-code' };
    if (c !== CODE || used.has(c)) throw { code: 'auth/invalid-action-code' };
    return 'jana@example.com';
  },
  confirmReset: async (c: string, p: string) => {
    log.push(`confirm ${c} ${p}`);
    if (used.has(c)) throw { code: 'auth/invalid-action-code' };
    used.add(c);
  },
  strength: async () => ({ score: 3 as const, label: 'dobré', advice: '' }),
};
const text = () => root.textContent ?? '';
const title = () => root.querySelector('h1')?.textContent;
const INVALID = actionErrorText({ code: 'auth/invalid-action-code' });

await renderAction(root, `?mode=verifyEmail&oobCode=${CODE}&apiKey=ATTACKER&continueUrl=https://evil.example`, calls);
eq('verify: done, the code alone given to Firebase', [title(), log], ['E-mail je ověřený', [`verify ${CODE}`]]);
const open = root.querySelector<HTMLAnchorElement>('a.btn');
eq('verify: „Otevřít EZDraft“ opens the app by a link that carries nothing – never the continueUrl', [open?.textContent, open?.getAttribute('href'), APP_LINK, text().includes('evil')], ['Otevřít EZDraft', 'aidraft://open', 'aidraft://open', false]);
eq('verify: never a dead end – what to do without the app or on another computer', text().includes('na jiném počítači'), true);
log.length = 0;
await renderAction(root, `?mode=verifyEmail&oobCode=${CODE}`, calls);
eq('verify: the link used again – said, nothing else done, no way to the app offered as if it worked', [title(), root.querySelector('.acc-error')?.textContent, !!root.querySelector('a.btn'), log], ['E-mail se nepodařilo ověřit', INVALID, false, [`verify ${CODE}`]]);
log.length = 0;
await renderAction(root, '?mode=verifyEmail&oobCode=Foreign_project_code_123', calls);
eq('verify: a code of another project (foreign) – the same message', [title(), root.querySelector('.acc-error')?.textContent], ['E-mail se nepodařilo ověřit', INVALID]);
log.length = 0;
await renderAction(root, '?mode=recoverEmail&oobCode=AbCdEf_0123456789', calls);
eq('not ours: a clear message, Firebase never asked', [title(), log], ['Odkaz nefunguje', []]);
eq('the message says what to do', text().includes('požádejte o nový'), true);

// ---- a new password
used = new Set();
log.length = 0;
let done = renderAction(root, `?mode=resetPassword&oobCode=${CODE}`, calls);
await settle(20);
const pw = root.querySelector<HTMLInputElement>('input[name="password"]')!;
eq('reset: the code checked first, then the form for the account', [log, title(), text().includes('jana@example.com'), pw.autocomplete, !!root.querySelector('.pw-meter')], [[`check ${CODE}`], 'Nové heslo', true, 'new-password', true]);
const submit = async () => {
  root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
};
pw.value = '1234567';
await submit();
eq('reset: under 8 characters refused, nothing sent', [root.querySelector('.acc-error')?.textContent, log.length], ['Heslo musí mít aspoň 8 znaků.', 1]);
pw.value = 'kapr-lampa-mlynek';
await submit();
await done;
eq('reset: set, the field emptied, the way to the app offered', [log.at(-1), title(), pw.value, root.querySelector('a.btn')?.getAttribute('href')], [`confirm ${CODE} kapr-lampa-mlynek`, 'Heslo je změněné', '', 'aidraft://open']);
log.length = 0;
await renderAction(root, `?mode=resetPassword&oobCode=${CODE}`, calls);
eq('reset: the link used again – said before any form', [title(), !!root.querySelector('form'), log], ['Odkaz nefunguje', false, [`check ${CODE}`]]);
await renderAction(root, '?mode=resetPassword&oobCode=Expired_0123456789', calls);
eq('reset: an expired link – said', root.querySelector('.acc-error')?.textContent, INVALID);
// Used in another tab between the check and the confirmation.
used = new Set();
done = renderAction(root, `?mode=resetPassword&oobCode=${CODE}`, calls);
await settle(20);
used.add(CODE);
root.querySelector<HTMLInputElement>('input[name="password"]')!.value = 'kapr-lampa-mlynek';
await submit();
await done;
eq('reset: used meanwhile – said, nothing changed', [title(), root.querySelector('.acc-error')?.textContent], ['Heslo se nepodařilo změnit', INVALID]);

// The page's build and its address (G4): only the Firebase web config gets in (never the desktop OAuth
// client of .env.local); Auth on the page keeps nothing and loads no popup helper.
const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
eq('build: only VITE_FIREBASE_* variables', /envPrefix:\s*\[\s*'VITE_FIREBASE_'\s*\]/.test(read('vite.auth.config.ts')), true);
const page = read('src/authpage.ts');
eq('page: Auth in memory, no getAuth (popup/redirect helper)', [/initializeAuth\([^)]*inMemoryPersistence/.test(page), /\bgetAuth\(/.test(page)], [true, false]);
eq('page: the code leaves the address before anything else', page.indexOf('history.replaceState') < page.indexOf('renderAction(root'), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
