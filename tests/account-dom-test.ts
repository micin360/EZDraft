// D-183: the account dialogs (sign in with e-mail and password, create an account with the strength
// meter – always the same answer, the account works after the link in the e-mail; an unverified account is
// refused with „Poslat odkaz znovu“), forgotten password, changing the password and „Lidé“ in the sharing
// dialog (add, change role, remove with „Vrátit“, people of another project) – with fake calls, no Firebase.
import { settle } from './dom-setup';
import type { CloudUser } from '../src/cloud/auth';
import type { Person } from '../src/cloud/people';
import type { PeopleSink } from '../src/cloud/peopleview';
const { signInDialog, changePasswordDialog } = await import('../src/cloud/accountview');
const { peopleSection } = await import('../src/cloud/peopleview');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const user = (over: Partial<CloudUser> = {}): CloudUser => ({ uid: 'u1', name: 'Jana', email: 'jana@example.com', photo: null, verified: true, password: true, google: false, ...over });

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
  say: (text: string) => void log.push(`said ${text}`),
  account: () => null,
  watch: () => undefined,
  google: () => void log.push('google'),
  signedIn: (u: CloudUser) => {
    signed = u;
  },
};
const calls = {
  signInEmail: async (e: string, p: string) => {
    log.push(`signin ${e} ${p}`);
    if (p !== 'spravne-heslo') throw { code: 'auth/invalid-credential' };
    if (e === 'neovereny@example.com') throw { code: 'app/unverified' };
    return user({ email: e });
  },
  signUpEmail: async (e: string, p: string, n: string) => void log.push(`signup ${e} ${p} ${n}`),
  resetPassword: async (e: string) => void log.push(`reset ${e}`),
  resendVerification: async (e: string, p: string) => (log.push(`resend ${e} ${p}`), true),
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
type('email', ' Jana@Example.com ');
type('password', 'spatne');
await submit();
eq('sign in: wrong password – one text for both, dialog stays', [error(), log.at(-1), dlg.open], ['Nesprávný e-mail nebo heslo.', 'signin jana@example.com spatne', true]);
type('password', 'spravne-heslo');
await submit();
eq('sign in: the account is taken, dialog closed', [(signed as CloudUser | null)?.email, dlg.open], ['jana@example.com', false]);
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
type('email', 'novy@example.com');
await clickText('Nemáte účet? Vytvořit účet');
eq('switch to create: the e-mail kept, new-password field, meter', [title(), input('email').value, input('password').autocomplete, !!dlg.querySelector('.pw-meter')], ['Vytvořit účet', 'novy@example.com', 'new-password', true]);
type('password', 'kratke');
await settle(200);
eq('meter: very weak with advice', [q('.pw-meter').dataset.score, q('.pw-text').textContent], ['0', 'Síla hesla: velmi slabé. Heslo musí mít aspoň 8 znaků.']);
await submit();
eq('create: under 8 characters refused', [error(), log.some((l) => l.startsWith('signup'))], ['Heslo musí mít aspoň 8 znaků.', false]);
{
  const works = calls.signUpEmail;
  calls.signUpEmail = async () => {
    throw { code: 'auth/network-request-failed' };
  };
  type('password', 'dlouhe-heslo');
  await submit();
  calls.signUpEmail = works;
  eq('create: the connection lost – not known whether it was created, never a failure', [error().startsWith('Server neodpověděl, takže nevíme, jestli účet vznikl.'), title()], [true, 'Vytvořit účet']);
}
type('password', 'slabeheslo');
type('name', 'Nový Kolega');
await settle(200);
eq('meter: a weak password says so before confirming', q('.pw-text').textContent, 'Síla hesla: průměrné. Přidejte slova.');
await submit();
eq('create: a weak password may be used (owner 2026-12-22), then „check the e-mail“', [log.at(-1), title(), dlg.textContent?.includes('novy@example.com'), signed === null || (signed as CloudUser).email !== 'novy@example.com'], ['signup novy@example.com slabeheslo Nový Kolega', 'Zkontrolujte e-mail', true, true]);
eq('create: the same page whatever happened – nothing about an existing account, works after the link', [dlg.textContent?.includes('existuje'), dlg.textContent?.includes('Účet začne fungovat po ověření e-mailu')], [false, true]);
await clickText('Přihlásit se');
eq('create → „Přihlásit se“: the sign-in with the e-mail filled in', [title(), input('email').value], ['Přihlásit se', 'novy@example.com']);

// ---- an account whose e-mail is not verified yet
signInDialog(host, calls, 'signin', 'neovereny@example.com');
const before = signed;
type('password', 'spravne-heslo');
await submit();
eq('unverified: refused, said, nothing taken, the link offered again', [error().startsWith('E-mail ještě není ověřený.'), signed === before, dlg.open, !!dlg.querySelector('.acc-error button')], [true, true, true, true]);
await clickText('Poslat odkaz znovu');
eq('unverified: the link sent again (with the typed password), said', [log.at(-1), error().startsWith('Odkaz jsme poslali znovu na neovereny@example.com.')], ['resend neovereny@example.com spravne-heslo', true]);
{
  const works = calls.resendVerification;
  signInDialog(host, calls, 'signin', 'neovereny@example.com');
  type('password', 'spravne-heslo');
  await submit();
  calls.resendVerification = async () => {
    throw { code: 'auth/network-request-failed' };
  };
  await clickText('Poslat odkaz znovu');
  eq('the link again, the connection lost: not known whether it was sent', error().startsWith('Server neodpověděl, takže nevíme, jestli odkaz odešel.'), true);
  const away = async () => {
    signInDialog(host, calls, 'signin', 'neovereny@example.com');
    type('password', 'spravne-heslo');
    await submit();
    [...dlg.querySelectorAll('button')].find((x) => x.textContent === 'Poslat odkaz znovu')!.click();
    host.close();
    await settle(20);
    return log.at(-1);
  };
  const lost = await away();
  calls.resendVerification = works;
  eq('… the dialog closed meanwhile: said all the same, both ways', [lost?.startsWith('said Server neodpověděl'), (await away())?.startsWith('said Odkaz jsme poslali znovu')], [true, true]);
  calls.resendVerification = async () => {
    throw { code: 'auth/too-many-requests' };
  };
  eq('… refused by the server: said too', await away(), 'said Příliš mnoho pokusů. Počkejte chvíli a zkuste to znovu.');
  calls.resendVerification = async () => false;
  eq('… verified meanwhile: nothing was sent, said so', await away(), 'said E-mail už je ověřený. Přihlaste se.');
  calls.resendVerification = works;
  const creates = calls.signUpEmail;
  calls.signUpEmail = async () => {
    throw { code: 'auth/network-request-failed' };
  };
  signInDialog(host, calls, 'signup', 'novy@example.com');
  type('password', 'dlouhe-heslo');
  q<HTMLFormElement>('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  host.close();
  await settle(20);
  calls.signUpEmail = creates;
  eq('… and an account not known to be created', log.at(-1)?.startsWith('said Server neodpověděl, takže nevíme, jestli účet vznikl.'), true);
}
host.close();

// ---- forgotten password
signInDialog(host, calls, 'signin', 'jana@example.com');
await clickText('Zapomenuté heslo?');
eq('reset: e-mail kept, no password field', [title(), input('email').value, !!input('password')], ['Zapomenuté heslo', 'jana@example.com', false]);
await submit();
{
  signInDialog(host, calls, 'reset', 'jana@example.com');
  q<HTMLFormElement>('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  signInDialog(host, calls, 'signup');
  await settle(20);
  eq('reset: another dialog shown by then – said, the dialog stays', [title(), log.at(-1)?.startsWith('said Pokud k adrese jana@example.com existuje účet')], ['Vytvořit účet', true]);
  signInDialog(host, calls, 'reset', 'jana@example.com');
  await submit();
}
eq('reset: sent, and the text never says whether the account exists', [log.at(-1), title(), dlg.textContent?.includes('Pokud k adrese jana@example.com existuje účet')], ['reset jana@example.com', 'Odkaz je na cestě', true]);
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
  let server: Person[] = [{ email: 'a@example.com', role: 'admin' }, { email: 'e@example.com', role: 'editor' }];
  let failNext = false;
  let hold: Promise<void> | null = null;
  const box = peopleSection({
    people: server,
    manage: true,
    ownEmails: ['me@example.com'],
    calls: {
      update: async (change) => {
        if (hold) await hold;
        if (failNext) {
          failNext = false;
          throw { code: 'unavailable' };
        }
        server = change(server);
        return server;
      },
      otherProjects: async () => [
        { id: 'p2', title: 'Jiný', people: [{ email: 'e@example.com', role: 'viewer' }, { email: 'n@example.com', role: 'viewer' }] },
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
  eq('people: the list with roles, heading counts', [box.querySelector('h3')!.textContent, emails()], ['Lidé (2)', ['a@example.com', 'e@example.com']]);
  eq('people: the new person is an Editor by default', box.querySelector<HTMLSelectElement>('.people-add select')!.value, 'editor');
  await add('ME@example.com');
  eq('people: own e-mail refused', [say(), server.length], ['Svůj vlastní e-mail přidávat nemusíte – projekt už máte.', 2]);
  await add(' Nova@Example.com ', 'viewer');
  eq('people: added (normalized) with the chosen role – invited (D-191)', server.at(-1), { email: 'nova@example.com', role: 'viewer', status: 'pending' });
  eq('people: field emptied', box.querySelector<HTMLInputElement>('.people-input')!.value, '');
  // While the server answers, the role is chosen again and the next e-mail written: neither is mixed in (#575).
  {
    const [was, field, as] = [server, box.querySelector<HTMLInputElement>('.people-input')!, box.querySelector<HTMLSelectElement>('.people-add select')!];
    let free = () => {};
    hold = new Promise((r) => (free = r));
    void add('prvni@example.com', 'viewer');
    await settle(20);
    field.value = 'druhy@example.com';
    as.value = 'admin';
    free();
    hold = null;
    await settle(20);
    eq('people: added with the role chosen then, the next e-mail stays', [server.at(-1)?.email, server.at(-1)?.role, field.value], ['prvni@example.com', 'viewer', 'druhy@example.com']);
    [...[...box.querySelectorAll('.people-row')].find((r) => r.querySelector('.people-email')!.textContent === 'prvni@example.com')!.querySelectorAll('button')].find((x) => x.textContent === 'Odvolat')!.click();
    await settle(20);
    server = was;
    field.value = '';
    as.value = 'viewer';
  }
  const sel = box.querySelectorAll<HTMLSelectElement>('.people-row select')[1];
  sel.value = 'admin';
  sel.dispatchEvent(new Event('change'));
  await settle(20);
  eq('people: role changed', server[1], { email: 'e@example.com', role: 'admin' });
  const rowOf = (email: string) => [...box.querySelectorAll('.people-row')].find((r) => r.querySelector('.people-email')!.textContent === email)!;
  [...rowOf('e@example.com').querySelectorAll('button')].find((b) => b.textContent === 'Odvolat')!.click();
  await settle(20);
  eq('people: revoked, „Vrátit“ offered', [emails(), (box.querySelector('.people-undo') as HTMLElement).hidden, box.querySelector('.people-undo')!.textContent], [['a@example.com', 'nova@example.com'], false, 'Pozvánka odvolána: e@example.com Vrátit']);
  box.querySelector<HTMLButtonElement>('.people-undo button')!.click();
  await settle(20);
  eq('people: „Vrátit“ puts them back at their place with their role (invited again)', server, [
    { email: 'a@example.com', role: 'admin' },
    { email: 'e@example.com', role: 'admin', status: 'pending' },
    { email: 'nova@example.com', role: 'viewer', status: 'pending' },
  ]);
  failNext = true;
  await add('x@example.com');
  eq('people: a failed write is said, nothing changes', [say().startsWith('Seznam lidí se nepodařilo uložit'), server.length], [true, 3]);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Přidat lidi z jiného projektu…')!.click();
  await settle(20);
  const opts = [...box.querySelectorAll('.people-from option')].map((o) => o.textContent);
  eq('people: other projects with people only', opts, ['Jiný (2)']);
  box.querySelector<HTMLButtonElement>('.people-from button')!.click();
  await settle(20);
  eq('people: from another project only the missing ones come', [server.map((p) => p.email), say()], [['a@example.com', 'e@example.com', 'nova@example.com', 'x@example.com', 'n@example.com'].filter((e) => e !== 'x@example.com'), 'Přidán 1 člověk.']);
  box.remove();
}
// Another Správce changes the list between this one's look and its write (G4 #347): the change is made to
// the server's list – nobody removed comes back, a full list or a person added meanwhile is said.
{
  let server: Person[] = [{ email: 'me@example.com', role: 'admin' }, { email: 'b@example.com', role: 'editor' }, { email: 'c@example.com', role: 'viewer' }];
  const box = peopleSection({
    people: server,
    manage: true,
    ownEmails: ['me@example.com'],
    calls: { update: async (change) => (server = change(server)), otherProjects: async () => [] },
  });
  document.body.append(box);
  const say = () => box.querySelector('.acc-error')!.textContent;
  const row = (email: string) => [...box.querySelectorAll('.people-row')].find((r) => r.querySelector('.people-email')!.textContent === email)!;
  eq('own row of a Správce: role shown, nothing to change or remove', [!!row('me@example.com').querySelector('select'), !!row('me@example.com').querySelector('button'), row('me@example.com').querySelector('.people-role-text')?.textContent], [false, false, 'Správce (vy)']);
  server = server.filter((p) => p.email !== 'b@example.com'); // removed by the other Správce
  const sel = row('b@example.com').querySelector('select')!;
  sel.value = 'admin';
  sel.dispatchEvent(new Event('change'));
  await settle(20);
  eq('role of someone removed meanwhile: not added back, said', [server.map((p) => p.email), say()], [['me@example.com', 'c@example.com'], 'b@example.com mezitím ze seznamu odebral někdo jiný.']);
  server = [...server, { email: 'd@example.com', role: 'viewer' }]; // added by the other Správce
  box.querySelector<HTMLInputElement>('.people-input')!.value = 'd@example.com';
  box.querySelector<HTMLButtonElement>('.people-add button')!.click();
  await settle(20);
  eq('adding someone added meanwhile: said, the field kept', [server.filter((p) => p.email === 'd@example.com').length, say(), box.querySelector<HTMLInputElement>('.people-input')!.value], [1, 'Tento člověk už v seznamu je – roli změníte v seznamu.', 'd@example.com']);
  [...row('c@example.com').querySelectorAll('button')].find((b) => b.textContent === 'Odvolat')!.click();
  await settle(20);
  server = [...server, ...Array.from({ length: 50 - server.length }, (_, i) => ({ email: `f${i}@example.com`, role: 'viewer' as const }))]; // filled meanwhile
  box.querySelector<HTMLButtonElement>('.people-undo button')!.click();
  await settle(20);
  eq('„Vrátit“ into a full list: not put back, said', [server.some((p) => p.email === 'c@example.com'), server.length, say()], [false, 50, 'c@example.com se už nevejde – projekt mezitím dosáhl 50 lidí.']);
  box.remove();
}
// D-191: each person's status; „Pozvat znovu“ for one who declined, „Poslat znovu“ and „Napsat e-mail“ for one
// who waits, „Odebrat“ for one who accepted.
{
  let server: Person[] = [
    { email: 'w@example.com', role: 'viewer', status: 'pending' },
    { email: 'j@example.com', role: 'editor', status: 'joined' },
    { email: 'd@example.com', role: 'viewer', status: 'declined' },
  ];
  const resent: (string[] | undefined)[] = [];
  const mailed: string[] = [];
  const box = peopleSection({
    people: server,
    manage: true,
    ownEmails: ['me@example.com'],
    calls: {
      update: async (change, resend) => {
        resent.push(resend);
        return (server = change(server));
      },
      otherProjects: async () => [],
      mail: async (email) => void mailed.push(email),
    },
  });
  document.body.append(box);
  const row = (email: string) => [...box.querySelectorAll('.people-row')].find((r) => r.querySelector('.people-email')!.textContent === email)!;
  const buttons = (email: string) => [...row(email).querySelectorAll('button')].map((b) => b.textContent);
  const status = (email: string) => row(email).querySelector('.people-status')?.textContent ?? '';
  eq('D-191 people: the status of each', ['w', 'j', 'd'].map((x) => status(`${x}@example.com`)), ['Čeká na přijetí', '', 'Odmítl(a) pozvánku']);
  eq('D-191 people: the buttons by status', ['w', 'j', 'd'].map((x) => buttons(`${x}@example.com`)), [['Poslat znovu', 'Napsat e-mail', 'Odvolat'], ['Odebrat'], ['Pozvat znovu', 'Odebrat']]);
  [...row('w@example.com').querySelectorAll('button')].find((b) => b.textContent === 'Napsat e-mail')!.click();
  await settle(20);
  eq('D-191 people: „Napsat e-mail“ to the person (nothing written)', [mailed, resent.length], [['w@example.com'], 0]);
  [...row('w@example.com').querySelectorAll('button')].find((b) => b.textContent === 'Poslat znovu')!.click();
  await settle(20);
  eq('D-191 people: „Poslat znovu“ asks for the invitation again, the list unchanged', [resent.at(-1), server.length], [['w@example.com'], 3]);
  [...row('d@example.com').querySelectorAll('button')].find((b) => b.textContent === 'Pozvat znovu')!.click();
  await settle(20);
  eq('D-191 people: „Pozvat znovu“ = waiting again', [server[2].status, status('d@example.com')], ['pending', 'Čeká na přijetí']);
  box.remove();
}
{
  const box = peopleSection({ people: [{ email: 'a@example.com', role: 'viewer' }], manage: false, ownEmails: [], calls: { update: async () => [], otherProjects: async () => [] } });
  eq('people: without the right to manage – read only', [!!box.querySelector('input'), !!box.querySelector('select'), box.querySelector('.people-role-text')!.textContent], [false, false, 'Čtenář']);
}


// #560 points 1 and 2: the dialog shows the people as the server has them when it opens (accepted or declined
// since the project was opened), and „Poslat znovu“ never says an invitation waits for someone who declined.
{
  const opened: Person[] = [
    { email: 'b@example.com', role: 'editor', status: 'pending' },
    { email: 'c@example.com', role: 'viewer', status: 'pending' },
  ];
  let server: Person[] = [
    { email: 'b@example.com', role: 'editor', status: 'joined' },
    { email: 'c@example.com', role: 'viewer', status: 'declined' },
  ];
  let sink!: PeopleSink;
  const box = peopleSection({
    people: opened,
    manage: true,
    ownEmails: ['me@example.com'],
    calls: { update: async (change) => (server = change(server)), otherProjects: async () => [] },
    live: (s) => void (sink = s),
  });
  document.body.append(box);
  const row = (email: string) => [...box.querySelectorAll('.people-row')].find((r) => r.querySelector('.people-email')!.textContent === email)!;
  const status = (email: string) => row(email).querySelector('.people-status')?.textContent ?? '';
  const buttons = (email: string) => [...row(email).querySelectorAll('button')].map((b) => b.textContent);
  eq('#560 1/2: before the fresh read – the list the project was opened with', [status('b@example.com'), status('c@example.com')], ['Čeká na přijetí', 'Čeká na přijetí']);
  // The owner focuses c's role meanwhile: the focus stays on it when the rows are drawn again.
  row('c@example.com').querySelector('select')!.focus();
  sink.show(server.map((p) => ({ ...p })));
  await settle(20);
  eq('#560 2: accepted – no „Čeká na přijetí“, only „Odebrat“', [status('b@example.com'), buttons('b@example.com')], ['', ['Odebrat']]);
  eq('#560 1: declined – „Odmítl(a) pozvánku“ and „Pozvat znovu“', [status('c@example.com'), buttons('c@example.com')], ['Odmítl(a) pozvánku', ['Pozvat znovu', 'Odebrat']]);
  eq('#560: the focus stays on the same control', document.activeElement?.getAttribute('aria-label'), 'Role – c@example.com');
  box.remove();
}
// „Poslat znovu“ when the person declined (or accepted) meanwhile: said as the server has it, nothing promised.
{
  let server: Person[] = [{ email: 'c@example.com', role: 'viewer', status: 'pending' }];
  const box = peopleSection({
    people: server,
    manage: true,
    ownEmails: [],
    calls: {
      update: async (change) => {
        server = [{ email: 'c@example.com', role: 'viewer', status: 'declined' }]; // declined just before
        return (server = change(server));
      },
      otherProjects: async () => [],
    },
  });
  document.body.append(box);
  const say = () => box.querySelector('.acc-error')!.textContent;
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Poslat znovu')!.click();
  await settle(20);
  eq('#560 1: „Poslat znovu“ to someone who declined meanwhile – said so, no false „čeká“', [say().includes('mezitím odmítl(a)'), say().includes('čeká v jeho EZDraftu'), !!box.querySelector('.people-declined')], [true, false, true]);
  box.remove();
}
// #566 1: someone left („Opustit projekt“) after the owner opened the project – the dialog no longer lists them.
{
  const box = peopleSection({
    people: [
      { email: 'b@example.com', role: 'viewer', status: 'joined' },
      { email: 'c@example.com', role: 'editor', status: 'joined' },
    ],
    manage: true,
    ownEmails: [],
    calls: { update: async () => [], otherProjects: async () => [] },
    live: (s) => s.show([{ email: 'c@example.com', role: 'editor', status: 'joined' }]),
  });
  document.body.append(box);
  await settle(20);
  const emails = [...box.querySelectorAll('.people-email')].map((e) => e.textContent);
  eq('#566 1: the person who left is gone from „Lidé“', [emails, box.textContent!.includes('Lidé (1)')], [['c@example.com'], true]);
  box.remove();
}
// #588: a list that comes while a write runs may be older than it: not shown at once, replaced by a newer one.
{
  let server: Person[] = [{ email: 'b@example.com', role: 'editor', status: 'pending' }];
  let sink!: PeopleSink;
  let written!: () => void;
  let failNext = false;
  const box = peopleSection({
    people: server,
    manage: true,
    ownEmails: [],
    calls: { update: async (change) => {
        await new Promise<void>((r) => (written = r));
        if (failNext) throw new Error('x');
        return (server = change(server));
      }, otherProjects: async () => [] },
    live: (s) => void (sink = s),
  });
  document.body.append(box);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Odvolat')!.click();
  await settle();
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'pending' }]);
  written();
  await settle(20);
  eq('#560: a list older than a write is not shown', box.querySelectorAll('.people-row').length, 0);
  sink.show([]);
  await settle(250);
  eq('#588: … nor later, when a newer one came', box.querySelectorAll('.people-row').length, 0);
  // Somebody else's change that came during the write is not lost: shown a moment after it.
  server = [{ email: 'b@example.com', role: 'editor', status: 'pending' }];
  sink.show(server);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Odvolat')!.click();
  await settle();
  sink.show([{ email: 'z@example.com', role: 'viewer', status: 'pending' }]);
  written();
  await settle(250);
  eq('#588: a list that came during a write is shown a moment after it', [...box.querySelectorAll('.people-email')].map((e) => e.textContent), ['z@example.com']);
  // A write that fails right after it doesn't lose somebody else's change either.
  server = [];
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'pending' }]);
  const revoke = () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Odvolat')!.click();
  revoke();
  await settle();
  sink.show([{ email: 'x@example.com', role: 'viewer', status: 'pending' }]);
  server = [{ email: 'q@example.com', role: 'viewer', status: 'pending' }];
  written();
  await settle();
  failNext = true;
  revoke();
  await settle();
  written();
  await settle(250);
  eq('#588: a held list survives a write that failed', [...box.querySelectorAll('.people-email')].map((e) => e.textContent), ['x@example.com']);
  box.remove();
}
// #588: until the list is known nothing is claimed and nothing is written; what is typed stays.
{
  let sink!: PeopleSink;
  let writes = 0;
  const read: string[] = [];
  const box = peopleSection({
    people: null,
    manage: true,
    ownEmails: [],
    calls: {
      update: async (change) => (writes++, change([{ email: 'b@example.com', role: 'editor', status: 'joined' }])),
      otherProjects: async () => [{ id: 'p2', title: 'Jiný', people: [{ email: 'old@example.com', role: 'viewer' }] }],
      peopleOf: async (id) => (read.push(id), [{ email: 'new@example.com', role: 'viewer', status: 'joined' }]),
    },
    live: (s) => void (sink = s),
  });
  document.body.append(box);
  sink.unknown('loading');
  const input = box.querySelector<HTMLInputElement>('.people-input')!;
  const role = box.querySelector<HTMLSelectElement>('.people-add select')!;
  const state = () => box.querySelector<HTMLElement>('[role="status"].muted')!;
  input.value = 'rozepsany@exa';
  role.value = 'viewer';
  input.focus();
  box.querySelector<HTMLButtonElement>('.people-add button')!.click();
  await settle();
  eq('#588 people not known: no count, not „Zatím s nikým“, nothing written', [box.querySelector('h3')!.textContent, box.textContent!.includes('Zatím s nikým'), writes, !state().textContent, state().textContent], ['Lidé', false, 0, false, 'Zjišťuji, s kým je projekt sdílený…']);
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'joined' }]);
  eq('#588 people known: listed, what was typed and the focus stay', [box.querySelector('h3')!.textContent, !state().textContent, input.value, role.value, document.activeElement === input], ['Lidé (1)', true, 'rozepsany@exa', 'viewer', true]);
  sink.show([]);
  eq('#588 people: nobody any more – now it is said', box.textContent!.includes('Zatím s nikým'), true);
  eq('#588 people known: „ještě nenačetl“ taken back', box.querySelector('.acc-error')!.textContent, '');
  // The focused person is gone: the focus goes to the heading, never lost.
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'joined' }, { email: 'c@example.com', role: 'viewer', status: 'pending' }]);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Odvolat')!.focus();
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'joined' }, { email: 'c@example.com', role: 'viewer', status: 'joined' }]);
  eq('#588 people: the focused button changed – the focus stays in the row', document.activeElement?.getAttribute('aria-label'), 'Role – c@example.com');
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'joined' }]);
  eq('#588 people: the focused row went away – the focus on the heading', document.activeElement === box.querySelector('h3'), true);
  sink.unknown('offline');
  eq('#588 people offline: said, the last list stays', [!state().textContent, box.querySelectorAll('.people-row').length], [false, 1]);
  const before = writes;
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Odebrat')!.click();
  await settle(40); // the same words as before: emptied, then set again (LiveLine, #598)
  eq('#588 people offline: nothing is changed, said', [writes - before, box.querySelector('.acc-error')!.textContent!.includes('není načtený')], [0, true]);
  // A list held during a write, then the connection lost: it doesn't unlock the list again.
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'joined' }]);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Odebrat')!.click();
  sink.show([{ email: 'b@example.com', role: 'viewer', status: 'joined' }]);
  sink.unknown('offline');
  await settle(250);
  eq('#588 people: a held list doesn’t hide a lost connection', state().textContent!.includes('nejde ověřit'), true);
  sink.unknown('denied');
  eq('#588 people refused: the last list isn’t left there', [box.querySelectorAll('.people-row').length, box.querySelector('h3')!.textContent], [0, 'Lidé']);
  sink.show([{ email: 'b@example.com', role: 'editor', status: 'joined' }]);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Přidat lidi z jiného projektu…')!.click();
  await settle();
  box.querySelector<HTMLButtonElement>('.people-from button')!.click();
  await settle();
  eq('#588 people of another project: as they are when added', [read, [...box.querySelectorAll('.people-email')].map((e) => e.textContent)], [['p2'], ['b@example.com', 'new@example.com']]);
  box.remove();
}

// #588 „Kdo má odkaz, může“: nothing chosen until known, „Nikdo“ always written, races with the server's state.
{
  const { linkSection } = await import('../src/cloud/linkview');
  const saves: string[] = [];
  let hold: Promise<void> | null = null;
  let failWith: unknown = null;
  let failFor = '';
  /** The choice a newer one replaced: not written. */
  let replaced = '';
  const v = linkSection((x) => async (expected) => {
    allowed.push(expected);
    saves.push(x);
    await hold;
    if (failWith && (!failFor || x === failFor)) throw failWith;
    return x !== replaced;
  });
  document.body.append(v.el);
  const radio = (x: string) => v.el.querySelector<HTMLInputElement>(`input[value="${x}"]`)!;
  const now = () => [...v.el.querySelectorAll('input')].map((r) => (r.disabled ? '-' : r.checked ? r.value : '')).join('');
  const err = () => v.el.querySelector('.acc-error')!.textContent!;
  const allowed: string[][] = [];
  eq('#588 link not known: nothing checked, nothing to choose, said', [now(), v.el.querySelector('input:checked') === null, v.el.textContent!.includes('Zjišťuji')], ['---', true, true]);
  radio('off').click();
  await settle();
  eq('#588 link not known: a click writes nothing', saves, []);
  v.show('off');
  radio('off').click();
  await settle();
  eq('#588 „Nikdo“ chosen already: clicked again it is still written', [saves.splice(0), now()], [['off'], 'off']);
  v.show('view');
  radio('off').focus();
  radio('off').click();
  await settle();
  eq('#588 „Nikdo“: written once', [saves.splice(0), now()], [['off'], 'off']);
  // The connection lost and back: the focus returns to the option.
  v.unknown('offline');
  eq('#588 link offline: nothing checked, said', [now(), v.el.textContent!.includes('offline')], ['---', true]);
  // As in a browser, where a disabled option loses the focus to the page.
  const elsewhere = document.body.appendChild(document.createElement('button'));
  elsewhere.focus();
  elsewhere.blur();
  elsewhere.remove();
  eq('#588 link offline: the focus is on no option', document.activeElement === radio('off'), false);
  v.show('edit');
  eq('#588 link known again: shown, the focus is back', [now(), document.activeElement === radio('off')], ['edit', true]);
  // An older state that comes during the write isn't shown; the choice made meanwhile is written after it.
  let release!: () => void;
  hold = new Promise((r) => (release = r));
  saves.length = 0;
  radio('off').click();
  await settle();
  v.show('view');
  eq('#588 link during a write: the choice stays shown', now(), 'off');
  radio('view').click();
  radio('edit').click();
  release();
  hold = null;
  await settle();
  eq('#588 link: the last choice is what was written last', [saves, now()], [['off', 'edit'], 'edit']);
  v.show('off');
  // Another's change that came during the write and nothing newer: shown a moment after it.
  hold = new Promise((r) => (release = r));
  radio('edit').click();
  await settle();
  v.show('view');
  release();
  hold = null;
  await settle(250);
  eq('#588 link: a state that came during the write is shown a moment later', now(), 'view');
  failWith = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  radio('off').click();
  await settle();
  eq('#588 link: a refused write – the server’s state again, said in Czech', [now(), err().includes('nepodařilo uložit'), /Missing/.test(err())], ['view', true, false]);
  v.show('off');
  eq('#588 link: the server has it after all – the failure is taken back', err(), '');
  // What the link may be when a choice is written: what the user saw at the click, never a state that came since.
  failWith = null;
  hold = new Promise((r) => (release = r));
  radio('view').click();
  await settle();
  v.show('view');
  v.show('off'); // somebody else switched it off right after
  release();
  hold = null;
  await settle();
  allowed.length = 0;
  radio('edit').click();
  await settle();
  eq('#588 link: chosen while the own choice is still shown – the new state isn’t taken as seen', allowed, [['view']]);
  v.show('view');
  allowed.length = 0;
  hold = new Promise((r) => (release = r));
  radio('edit').click();
  await settle();
  radio('view').click();
  release();
  hold = null;
  await settle();
  eq('#588 link: a waiting choice expects only what was written before it', allowed, [['view'], ['edit']]);
  v.show('edit'); // changed elsewhere since: what was written here before it counts no more
  allowed.length = 0;
  radio('view').click();
  await settle();
  eq('#588 link: the state seen since is the only one expected', allowed, [['edit']]);
  // The first choice replaced (never written), the second failed: tried again, only the state shown is expected.
  v.show('view');
  hold = new Promise((r) => (release = r));
  replaced = 'off';
  failFor = 'edit';
  failWith = new Error('x');
  radio('off').click();
  await settle();
  radio('edit').click();
  release();
  hold = null;
  await settle();
  allowed.length = 0;
  radio('edit').click();
  await settle();
  eq('#588 link: a replaced choice is never taken for written', allowed, [['view']]);
  v.el.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
