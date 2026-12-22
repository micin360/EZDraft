// D-183: the account dialogs (sign in with e-mail and password, create an account with the strength
// meter, forgotten password, verifying the e-mail, changing the password) and „Lidé“ in the sharing
// dialog (add, change role, remove with „Vrátit“, people of another project) – with fake calls, no Firebase.
import { settle } from './dom-setup';
import type { CloudUser } from '../src/cloud/auth';
import type { Person } from '../src/cloud/people';
const { signInDialog, verifyDialog, changePasswordDialog } = await import('../src/cloud/accountview');
const { peopleSection } = await import('../src/cloud/peopleview');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const user = (over: Partial<CloudUser> = {}): CloudUser => ({ uid: 'u1', name: 'Jana', email: 'jana@x.cz', photo: null, verified: false, password: true, google: false, ...over });

// The host: one dialog with a form, as CloudController.open makes it.
const dlg = document.createElement('dialog');
document.body.append(dlg);
const log: string[] = [];
let signed: CloudUser | null = null;
const host = {
  open(build: (f: HTMLFormElement) => void) {
    const f = document.createElement('form');
    f.method = 'dialog';
    build(f);
    dlg.replaceChildren(f);
    if (!dlg.open) dlg.showModal();
  },
  close: () => dlg.close(),
  google: () => void log.push('google'),
  signedIn: (u: CloudUser) => {
    signed = u;
  },
};
const calls = {
  signInEmail: async (e: string, p: string) => {
    log.push(`signin ${e} ${p}`);
    if (p !== 'spravne-heslo') throw { code: 'auth/invalid-credential' };
    return user({ email: e });
  },
  signUpEmail: async (e: string, p: string, n: string) => {
    log.push(`signup ${e} ${p} ${n}`);
    return { user: user({ email: e, name: n }), sent: true };
  },
  resetPassword: async (e: string) => void log.push(`reset ${e}`),
  resendVerification: async () => void log.push('resend'),
  refreshAccount: async () => user({ verified: log.includes('verified-now') }),
  changePassword: async (c: string, n: string) => {
    log.push(`change ${c} ${n}`);
    if (c !== 'stare-heslo') throw { code: 'auth/wrong-password' };
  },
  strength: async (pw: string) => ({ score: (pw.length > 15 ? 4 : pw.length > 9 ? 2 : 0) as 0 | 2 | 4, label: pw.length > 15 ? 'silné' : pw.length > 9 ? 'průměrné' : 'velmi slabé', advice: pw.length > 15 ? '' : 'Přidejte slova.' }),
};

const q = <T extends Element = HTMLElement>(s: string) => dlg.querySelector<T & Element>(s) as unknown as T;
const title = () => q('h2').textContent;
const input = (name: string) => q<HTMLInputElement>(`input[name="${name}"]`);
const type = (name: string, v: string) => {
  const i = input(name);
  i.value = v;
  i.dispatchEvent(new Event('input', { bubbles: true }));
};
const submit = async () => {
  const f = q<HTMLFormElement>('form');
  f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
};
const error = () => q('.acc-error').textContent;
const clickText = async (text: string) => {
  const b = [...dlg.querySelectorAll('button')].find((x) => x.textContent === text);
  if (!b) throw new Error(`no button „${text}“`);
  b.click();
  await settle(20);
};

// ---- sign in
signInDialog(host, calls);
eq('sign in: Google first, then e-mail and password', [title(), !!dlg.querySelector('.acc-google'), !!input('email'), input('password')?.type, input('password')?.autocomplete], ['Přihlásit se', true, true, 'password', 'current-password']);
type('email', 'nope');
type('password', 'x');
await submit();
eq('sign in: not an e-mail – said, nothing sent', [error(), log.length], ['Napište platnou e-mailovou adresu.', 0]);
type('email', ' Jana@X.cz ');
type('password', 'spatne');
await submit();
eq('sign in: wrong password – one text for both, dialog stays', [error(), log.at(-1), dlg.open], ['Nesprávný e-mail nebo heslo.', 'signin jana@x.cz spatne', true]);
type('password', 'spravne-heslo');
await submit();
eq('sign in: the account is taken, dialog closed', [(signed as CloudUser | null)?.email, dlg.open], ['jana@x.cz', false]);
{
  signInDialog(host, calls);
  const show = q<HTMLInputElement>('.acc-show input');
  show.checked = true;
  show.dispatchEvent(new Event('change'));
  eq('„Zobrazit heslo“ shows it', input('password').type, 'text');
  await clickText('Pokračovat přes Google');
  eq('„Pokračovat přes Google“ = the Google sign-in', [log.at(-1), dlg.open], ['google', false]);
}

// ---- create an account
signInDialog(host, calls);
type('email', 'novy@x.cz');
await clickText('Nemáte účet? Vytvořit účet');
eq('switch to create: the e-mail kept, new-password field, meter', [title(), input('email').value, input('password').autocomplete, !!dlg.querySelector('.pw-meter')], ['Vytvořit účet', 'novy@x.cz', 'new-password', true]);
type('password', 'kratke');
await settle(200);
eq('meter: very weak with advice', [q('.pw-meter').dataset.score, q('.pw-text').textContent], ['0', 'Síla hesla: velmi slabé. Heslo musí mít aspoň 8 znaků.']);
await submit();
eq('create: under 8 characters refused', [error(), log.some((l) => l.startsWith('signup'))], ['Heslo musí mít aspoň 8 znaků.', false]);
type('password', 'slabeheslo');
type('name', 'Nový Kolega');
await settle(200);
eq('meter: a weak password says so before confirming', q('.pw-text').textContent, 'Síla hesla: průměrné. Přidejte slova.');
await submit();
eq('create: a weak password may be used (owner 2026-12-22), then verify the e-mail', [log.at(-1), title(), dlg.textContent?.includes('novy@x.cz')], ['signup novy@x.cz slabeheslo Nový Kolega', 'Ověřte svůj e-mail', true]);

// ---- verify the e-mail
await clickText('Už jsem ověřil');
eq('not verified yet: said, dialog stays', [error().startsWith('E-mail zatím není ověřený'), dlg.open], [true, true]);
await clickText('Poslat znovu');
eq('send again', [log.at(-1), error()], ['resend', 'Odesláno. Zkontrolujte i složku se spamem.']);
log.push('verified-now');
await clickText('Už jsem ověřil');
eq('verified: the account read again and taken, dialog closed', [(signed as CloudUser | null)?.verified, dlg.open], [true, false]);
verifyDialog(host, calls, user(), false);
eq('verification e-mail not sent: said', dlg.textContent?.includes('se nepodařilo poslat'), true);
host.close();

// ---- forgotten password
signInDialog(host, calls, 'signin', 'jana@x.cz');
await clickText('Zapomenuté heslo?');
eq('reset: e-mail kept, no password field', [title(), input('email').value, !!input('password')], ['Zapomenuté heslo', 'jana@x.cz', false]);
await submit();
eq('reset: sent, and the text never says whether the account exists', [log.at(-1), title(), dlg.textContent?.includes('Pokud k adrese jana@x.cz existuje účet')], ['reset jana@x.cz', 'Odkaz je na cestě', true]);
host.close();

// ---- change the password
changePasswordDialog(host, calls, user());
type('current', 'spatne-stare');
type('next', 'nove-dlouhe-heslo-123');
await submit();
eq('change: a wrong current password said precisely', error(), 'Současné heslo není správné.');
type('current', 'stare-heslo');
type('next', '1234');
await submit();
eq('change: the new one too short', error(), 'Heslo musí mít aspoň 8 znaků.');
type('next', 'nove-dlouhe-heslo-123');
await submit();
eq('change: done', [log.at(-1), title()], ['change stare-heslo nove-dlouhe-heslo-123', 'Heslo je změněné']);
host.close();

// ---- „Lidé“ in the sharing dialog
{
  let server: Person[] = [{ email: 'a@x.cz', role: 'admin' }, { email: 'e@x.cz', role: 'editor' }];
  let failNext = false;
  const box = peopleSection({
    people: server,
    manage: true,
    ownEmails: ['me@x.cz'],
    calls: {
      update: async (change) => {
        if (failNext) {
          failNext = false;
          throw { code: 'unavailable' };
        }
        server = change(server);
        return server;
      },
      otherProjects: async () => [
        { id: 'p2', title: 'Jiný', people: [{ email: 'e@x.cz', role: 'viewer' }, { email: 'n@x.cz', role: 'viewer' }] },
        { id: 'p3', title: 'Prázdný', people: [] },
      ],
    },
  });
  document.body.append(box);
  const emails = () => [...box.querySelectorAll('.people-email')].map((e) => e.textContent);
  const say = () => box.querySelector('.acc-error')!.textContent;
  const add = async (email: string, role?: string) => {
    box.querySelector<HTMLInputElement>('.people-input')!.value = email;
    if (role) box.querySelector<HTMLSelectElement>('.people-add select')!.value = role;
    box.querySelector<HTMLButtonElement>('.people-add button')!.click();
    await settle(20);
  };
  eq('people: the list with roles, heading counts', [box.querySelector('h3')!.textContent, emails()], ['Lidé (2)', ['a@x.cz', 'e@x.cz']]);
  eq('people: the new person is an Editor by default', box.querySelector<HTMLSelectElement>('.people-add select')!.value, 'editor');
  await add('ME@x.cz');
  eq('people: own e-mail refused', [say(), server.length], ['Svůj vlastní e-mail přidávat nemusíte – projekt už máte.', 2]);
  await add(' Nova@X.cz ', 'viewer');
  eq('people: added (normalized) with the chosen role', server.at(-1), { email: 'nova@x.cz', role: 'viewer' });
  eq('people: field emptied', box.querySelector<HTMLInputElement>('.people-input')!.value, '');
  const sel = box.querySelectorAll<HTMLSelectElement>('.people-row select')[1];
  sel.value = 'admin';
  sel.dispatchEvent(new Event('change'));
  await settle(20);
  eq('people: role changed', server[1], { email: 'e@x.cz', role: 'admin' });
  box.querySelectorAll<HTMLButtonElement>('.people-row button')[1].click();
  await settle(20);
  eq('people: removed, „Vrátit“ offered', [emails(), (box.querySelector('.people-undo') as HTMLElement).hidden, box.querySelector('.people-undo')!.textContent], [['a@x.cz', 'nova@x.cz'], false, 'Odebráno: e@x.cz Vrátit']);
  box.querySelector<HTMLButtonElement>('.people-undo button')!.click();
  await settle(20);
  eq('people: „Vrátit“ puts them back at their place with their role', server, [
    { email: 'a@x.cz', role: 'admin' },
    { email: 'e@x.cz', role: 'admin' },
    { email: 'nova@x.cz', role: 'viewer' },
  ]);
  failNext = true;
  await add('x@x.cz');
  eq('people: a failed write is said, nothing changes', [say().startsWith('Seznam lidí se nepodařilo uložit'), server.length], [true, 3]);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Přidat lidi z jiného projektu…')!.click();
  await settle(20);
  const opts = [...box.querySelectorAll('.people-from option')].map((o) => o.textContent);
  eq('people: other projects with people only', opts, ['Jiný (2)']);
  box.querySelector<HTMLButtonElement>('.people-from button')!.click();
  await settle(20);
  eq('people: from another project only the missing ones come', [server.map((p) => p.email), say()], [['a@x.cz', 'e@x.cz', 'nova@x.cz', 'x@x.cz', 'n@x.cz'].filter((e) => e !== 'x@x.cz'), 'Přidáno 1 člověk.']);
  box.remove();
}
{
  const box = peopleSection({ people: [{ email: 'a@x.cz', role: 'viewer' }], manage: false, ownEmails: [], calls: { update: async () => [], otherProjects: async () => [] } });
  eq('people: without the right to manage – read only', [!!box.querySelector('input'), !!box.querySelector('select'), box.querySelector('.people-role-text')!.textContent], [false, false, 'Čtenář']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
