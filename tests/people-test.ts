// D-183: people a shared project is shared with by e-mail (roles, verified e-mail only, the list's
// changes and „Vrátit“, people of another project), the role from the project document, Czech texts of
// Firebase Auth errors, the password rules and the dev-only emulator switch.
import { addError, canManage, isEmail, MAX_PEOPLE, memberRole, mergePeople, normEmail, peopleFields, readPeople, restorePerson, verifiedEmail, withoutPerson, withPerson, type Person } from '../src/cloud/people';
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
const doc = { owner: 'o', people: ['a@example.com', 'e@example.com', 'v@example.com', 'junk@example.com', 'a@example.com', 7], roles: { 'a@example.com': 'admin', 'e@example.com': 'editor', 'v@example.com': 'viewer', 'junk@example.com': 'owner' } };
const people = readPeople(doc);
eq('readPeople: known roles only, no duplicates, stored order', people, [
  { email: 'a@example.com', role: 'admin' },
  { email: 'e@example.com', role: 'editor' },
  { email: 'v@example.com', role: 'viewer' },
]);
eq('readPeople: a document without people', readPeople({}), []);
eq('readPeople: malformed fields', readPeople({ people: 'a@example.com', roles: null }), []);
eq('peopleFields: people and roles agree', peopleFields(people), { people: ['a@example.com', 'e@example.com', 'v@example.com'], roles: { 'a@example.com': 'admin', 'e@example.com': 'editor', 'v@example.com': 'viewer' } });
eq('peopleFields → readPeople round trip', readPeople(peopleFields(people)), people);

// ---- whose role (verified e-mail only)
eq('verifiedEmail: only a verified one', [verifiedEmail({ email: 'A@example.com', verified: true }), verifiedEmail({ email: 'a@example.com', verified: false }), verifiedEmail(null)], ['a@example.com', '', '']);
eq('memberRole: listed + verified', memberRole(doc, { email: 'E@Example.com', verified: true }), 'editor');
eq('memberRole: listed but not verified = none', memberRole(doc, { email: 'e@example.com', verified: false }), null);
eq('memberRole: not listed', memberRole(doc, { email: 'z@example.com', verified: true }), null);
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
eq('withPerson: an existing one changes role in place', withPerson(people, 'v@example.com', 'admin')[2], { email: 'v@example.com', role: 'admin' });
eq('withoutPerson', withoutPerson(people, 'E@example.com').map((p) => p.email), ['a@example.com', 'v@example.com']);
const removed = withoutPerson(people, 'e@example.com');
eq('restorePerson: back at its place with its role', restorePerson(removed, people[1], 1), people);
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
