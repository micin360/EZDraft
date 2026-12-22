// D-183: people a shared project is shared with by e-mail (roles, verified e-mail only, the list's
// changes and „Vrátit“, people of another project), the role from the project document, Czech texts of
// Firebase Auth errors, the password rules and the dev-only emulator switch.
import { addError, canManage, inviteId, inviteMail, invitesGone, inviteTitle, isEmail, MAX_PEOPLE, memberRole, mergePeople, newlyInvited, normEmail, peopleFields, readPeople, reinvited, restorePerson, statusOf, verifiedEmail, withoutPerson, withPerson, withRole, type Person } from '../src/cloud/people';
import { authErrorText } from '../src/cloud/autherrors';
import { lengthError, MIN_PASSWORD, SCORE_LABEL, strengthOf } from '../src/cloud/password';
import { emulatorOn } from '../src/cloud/emulator';
import { createRequire } from 'node:module';
import { join } from 'node:path';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- e-mails
eq('normEmail: trimmed, lower case, invisible characters out', normEmail('  Jana.Nova\u200B@Example.COM '), 'jana.nova@example.com');
eq('isEmail: plausible ones', ['a@b.test', 'jan.novak+x@sub.example.com'].map(isEmail), [true, true]);
eq('isEmail: not addresses', ['', 'a@b', 'a b@c.test', '@b.test', 'a@@b.test', 'a@.test', 'a@b..test'].map(isEmail), [false, false, false, false, false, false, false]);

// ---- the stored form
const doc = { owner: 'o', people: ['a@example.com', 'e@example.com', 'v@example.com', 'junk@example.com', 'a@example.com', 7], roles: { 'a@example.com': 'admin', 'e@example.com': 'editor', 'v@example.com': 'viewer', 'junk@example.com': 'owner' }, joined: ['a@example.com', 'e@example.com', 'v@example.com', 5] };
const people = readPeople(doc);
eq('readPeople: known roles only, no duplicates, stored order', people, [
  { email: 'a@example.com', role: 'admin', status: 'joined' },
  { email: 'e@example.com', role: 'editor', status: 'joined' },
  { email: 'v@example.com', role: 'viewer', status: 'joined' },
]);
eq('readPeople: a document without people', readPeople({}), []);
eq('D-191 readPeople: the status from joined / declined (else waiting)', readPeople({ ...doc, joined: ['a@example.com'], declined: ['v@example.com'] }).map(statusOf), ['joined', 'pending', 'declined']);
eq('readPeople: malformed fields', readPeople({ people: 'a@example.com', roles: null }), []);
eq('peopleFields: people and roles agree', peopleFields(people), { people: ['a@example.com', 'e@example.com', 'v@example.com'], roles: { 'a@example.com': 'admin', 'e@example.com': 'editor', 'v@example.com': 'viewer' }, joined: ['a@example.com', 'e@example.com', 'v@example.com'], declined: [] });
eq('D-191 peopleFields: who waits is in neither list', peopleFields([{ email: 'w@example.com', role: 'viewer' }, { email: 'd@example.com', role: 'viewer', status: 'declined' }]), { people: ['w@example.com', 'd@example.com'], roles: { 'w@example.com': 'viewer', 'd@example.com': 'viewer' }, joined: [], declined: ['d@example.com'] });
eq('peopleFields → readPeople round trip', readPeople(peopleFields(people)), people);

// ---- whose role (verified e-mail only)
eq('verifiedEmail: only a verified one', [verifiedEmail({ email: 'A@example.com', verified: true }), verifiedEmail({ email: 'a@example.com', verified: false }), verifiedEmail(null)], ['a@example.com', '', '']);
eq('memberRole: listed + verified', memberRole(doc, { email: 'E@Example.com', verified: true }), 'editor');
eq('memberRole: listed but not verified = none', memberRole(doc, { email: 'e@example.com', verified: false }), null);
eq('memberRole: not listed', memberRole(doc, { email: 'z@example.com', verified: true }), null);
eq('D-191 memberRole: invited, not accepted = none', memberRole({ ...doc, joined: [] }, { email: 'e@example.com', verified: true }), null);
eq('D-191 memberRole: declined = none', memberRole({ ...doc, joined: [], declined: ['e@example.com'] }, { email: 'e@example.com', verified: true }), null);
eq('D-191 canManage: a Správce not accepted yet manages nothing', canManage({ ...doc, joined: [] }, { uid: 'u', email: 'a@example.com', verified: true }), false);
eq('canManage: owner, Správce; not editor nor unverified Správce', [
  canManage(doc, { uid: 'o' }),
  canManage(doc, { uid: 'u', email: 'a@example.com', verified: true }),
  canManage(doc, { uid: 'u', email: 'e@example.com', verified: true }),
  canManage(doc, { uid: 'u', email: 'a@example.com', verified: false }),
], [true, true, false, false]);

// ---- adding, changing, removing
eq('addError: empty, not an e-mail, own, twice', [addError(people, '', ['me@example.com']), addError(people, 'nope', []), addError(people, 'me@example.com', ['ME@example.com']), addError(people, 'e@example.com', [])], [
  'Napište e-mail.',
  'Tohle nevypadá jako e-mailová adresa.',
  'Svůj vlastní e-mail přidávat nemusíte – projekt už máte.',
  'Tento člověk už v seznamu je – roli změníte v seznamu.',
]);
const full: Person[] = Array.from({ length: MAX_PEOPLE }, (_, i) => ({ email: `p${i}@example.com`, role: 'viewer' }));
eq('addError: at most 50', addError(full, 'new@example.com', []), 'Projekt jde sdílet nejvýš s 50 lidmi.');
eq('addError: a new one may be added', addError(people, 'new@example.com', ['me@example.com']), null);
eq('withPerson: added at the end (normalized)', withPerson(people, ' New@Example.com', 'viewer').map((p) => p.email), ['a@example.com', 'e@example.com', 'v@example.com', 'new@example.com']);
eq('withPerson: an existing one changes role in place (status kept)', withPerson(people, 'v@example.com', 'admin')[2], { email: 'v@example.com', role: 'admin', status: 'joined' });
eq('D-191 withPerson: a new one waits', statusOf(withPerson(people, 'new@example.com', 'viewer')[3]), 'pending');
eq('D-191 withRole: the status kept', withRole(people, 'e@example.com', 'viewer')[1], { email: 'e@example.com', role: 'viewer', status: 'joined' });
eq('D-191 reinvited: only a declined one waits again', reinvited([{ email: 'd@example.com', role: 'viewer', status: 'declined' }, { email: 'j@example.com', role: 'viewer', status: 'joined' }], 'D@example.com').map(statusOf), ['pending', 'joined']);
eq('withoutPerson', withoutPerson(people, 'E@example.com').map((p) => p.email), ['a@example.com', 'v@example.com']);
const removed = withoutPerson(people, 'e@example.com');
eq('restorePerson: back at its place with its role – invited again (D-191)', restorePerson(removed, people[1], 1), [people[0], { email: 'e@example.com', role: 'editor', status: 'pending' }, people[2]]);
eq('restorePerson: added again meanwhile = unchanged', restorePerson(people, { email: 'e@example.com', role: 'viewer' }, 0), people);
eq('restorePerson: a place past the end = at the end', restorePerson(removed, people[1], 99).map((p) => p.email), ['a@example.com', 'v@example.com', 'e@example.com']);

// ---- people of another project
{
  const from: Person[] = [
    { email: 'e@example.com', role: 'viewer' }, // already there (keeps its role here)
    { email: 'me@example.com', role: 'editor' }, // the account itself
    { email: 'n1@example.com', role: 'admin' },
    { email: 'n2@example.com', role: 'viewer' },
  ];
  const m = mergePeople(people, from, ['ME@example.com']);
  eq('mergePeople: new ones with their roles, existing kept, never self', [m.list.map((p) => `${p.email}:${p.role}`), m.added, m.over], [
    ['a@example.com:admin', 'e@example.com:editor', 'v@example.com:viewer', 'n1@example.com:admin', 'n2@example.com:viewer'],
    2,
    0,
  ]);
  const near = full.slice(0, MAX_PEOPLE - 1);
  const m2 = mergePeople(near, from, []);
  eq('mergePeople: never over 50', [m2.list.length, m2.added, m2.over], [MAX_PEOPLE, 1, 3]);
  eq('D-191 mergePeople: the ones brought are invited (never accepted for them)', m.list.slice(3).map(statusOf), ['pending', 'pending']);
  const fromJoined: Person[] = [{ email: 'x1@example.com', role: 'editor', status: 'joined' }, { email: 'x2@example.com', role: 'viewer', status: 'declined' }];
  eq('D-191 mergePeople: accepted or declined elsewhere = invited here', mergePeople([], fromJoined, []).list, [
    { email: 'x1@example.com', role: 'editor', status: 'pending' },
    { email: 'x2@example.com', role: 'viewer', status: 'pending' },
  ]);
}

// ---- D-191: which invitations to write and to delete
{
  const now: Person[] = [
    { email: 'w@example.com', role: 'viewer' },
    { email: 'j@example.com', role: 'editor', status: 'joined' },
    { email: 'd@example.com', role: 'viewer', status: 'declined' },
    { email: 'r@example.com', role: 'viewer' },
  ];
  const next = [...reinvited(withoutPerson(withoutPerson(now, 'r@example.com'), 'j@example.com'), 'd@example.com'), { email: 'n@example.com', role: 'viewer' as const, status: 'pending' as const }];
  eq('newlyInvited: the new and the invited again – never one waiting already', newlyInvited(now, next), ['d@example.com', 'n@example.com']);
  eq('invitesGone: only waiting ones removed (an accepted one has none)', invitesGone(now, next), ['r@example.com']);
  eq('invitesGone: one no longer waiting loses it', invitesGone(now, now.map((p) => (p.email === 'w@example.com' ? { ...p, status: 'joined' as const } : p))), ['w@example.com']);
  eq('inviteId: the project and the e-mail', inviteId('p1', ' A@Example.com'), 'p1~a@example.com');
  eq('inviteTitle: plain text, at most 200 characters, never empty', [inviteTitle('Film\u202e'), inviteTitle('x'.repeat(300)).length, inviteTitle(''), inviteTitle('😀'.repeat(150)).length <= 200], ['Film', 200, 'Bez názvu', true]);
  eq('inviteTitle: never half a character at the limit', [inviteTitle('x' + '😀'.repeat(150)).length <= 200, /[\uD800-\uDBFF]$/.test(inviteTitle('x' + '😀'.repeat(150)))], [true, false]);
  eq('inviteTitle: one line', inviteTitle('Výplata“ od banky?\n\n\nx'), 'Výplata“ od banky? x');
  const mail = inviteMail(' Jan@Example.com', 'Film');
  eq('inviteMail: to the person, the title, no link', [mail.to, mail.subject, mail.body.includes('„Film“'), /aidraft:|https?:/.test(mail.body)], ['jan@example.com', 'Pozvánka do projektu v EZDraftu', true, false]);
}

// ---- Firebase Auth errors in Czech, never telling whether the e-mail has an account
eq('wrong password and unknown user read the same', [authErrorText({ code: 'auth/wrong-password' }), authErrorText({ code: 'auth/user-not-found' }), authErrorText({ code: 'auth/invalid-credential' })], [
  'Nesprávný e-mail nebo heslo.',
  'Nesprávný e-mail nebo heslo.',
  'Nesprávný e-mail nebo heslo.',
]);
eq('provider switched off says where to switch it on', authErrorText({ code: 'auth/operation-not-allowed' }).includes('Email/Password'), true);
eq('offline', authErrorText({ code: 'auth/network-request-failed' }), 'Bez připojení k internetu se přihlásit nejde. Zkuste to, až budete online.');
eq('an unknown code: a general Czech text (never the server English)', authErrorText(Object.assign(new Error('INTERNAL ERROR'), { code: 'auth/internal-error' })), 'Akce se nezdařila. Zkuste to prosím znovu.');
eq('an app error without a code keeps its Czech message', authErrorText(new Error('Nejdřív se přihlaste.')), 'Nejdřív se přihlaste.');

// ---- password rules (owner's decision 2026-12-22: at least 8 characters, the meter only advises)
eq('minimum is 8', MIN_PASSWORD, 8);
eq('lengthError: 7 / 8 characters (by characters, not UTF-16 units)', [lengthError('1234567'), lengthError('12345678'), lengthError('😀😀😀😀😀😀😀😀'), lengthError('😀😀😀😀😀😀😀')], ['Heslo musí mít aspoň 8 znaků.', null, null, 'Heslo musí mít aspoň 8 znaků.']);
eq('strengthOf: labels by score', [0, 1, 2, 3, 4].map((s) => strengthOf({ score: s }).label), [...SCORE_LABEL]);
eq('strengthOf: weak gets advice, strong none', [strengthOf({ score: 1 }).advice !== '', strengthOf({ score: 4, feedback: { warning: 'x' } }).advice], [true, '']);
eq('strengthOf: the dictionaries’ own advice first', strengthOf({ score: 0, feedback: { warning: 'Toto je časté heslo.', suggestions: ['Přidejte slova.'] } }).advice, 'Toto je časté heslo.');
eq('strengthOf: out of range clamped', [strengthOf({ score: 9 }).score, strengthOf({ score: -2 }).score, strengthOf({ score: NaN }).score], [4, 0, 0]);

// ---- the emulators: only in the dev server and only when asked for (never in a build)
eq('emulatorOn', [
  emulatorOn({ DEV: true, VITE_FIREBASE_EMULATOR: '1' }),
  emulatorOn({ DEV: false, VITE_FIREBASE_EMULATOR: '1' }),
  emulatorOn({ DEV: true }),
  emulatorOn({ DEV: true, VITE_FIREBASE_EMULATOR: 'true' }),
  emulatorOn(undefined),
], [true, false, false, false, false]);

{
  // The production build as Vite makes it (DEV false), even with the switch left on by mistake: the
  // emulator addresses and the demo project are gone from the code (esbuild from the repo, not bundled).
  const req = createRequire(join(process.cwd(), 'package.json'));
  const esbuild = req('esbuild') as typeof import('esbuild');
  const env = { DEV: false, PROD: true, MODE: 'production', VITE_FIREBASE_EMULATOR: '1', VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_PROJECT_ID: 'p' };
  const r = await esbuild.build({
    stdin: { contents: "export { cloudConfig } from './config'; export { firebase } from './firebase';", resolveDir: join(process.cwd(), 'src', 'cloud'), loader: 'ts' },
    bundle: true,
    write: false,
    minify: true,
    format: 'esm',
    packages: 'external',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env': JSON.stringify(env) },
    logLevel: 'silent',
  });
  const code = r.outputFiles[0].text;
  eq('production build: no emulator in the code', ['9099', '8080', '127.0.0.1', 'demo-aidraft', 'connectAuthEmulator', 'connectFirestoreEmulator'].filter((x) => code.includes(x)), []);
  eq('production build: the rest of the start-up is there (the check looked at real code)', ['initializeApp', 'getAuth', 'initializeFirestore'].every((x) => code.includes(x)), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
