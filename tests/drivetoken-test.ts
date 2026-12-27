// D-082: the Drive token refresh (src/cloud/auth.ts driveToken) – one shared refresh per account, a
// deadline of its own, and a late answer never overwrites or deletes the tokens of another sign-in.
// The real driveToken runs against a fake token endpoint (no request leaves the test).
import './offline-setup';
// Clearly fake configuration: only so that the refresh has a client to name (nothing is contacted).
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
Object.assign((import.meta as unknown as { env: Record<string, string> }).env, {
  VITE_FIREBASE_API_KEY: 'test-only-key',
  VITE_FIREBASE_PROJECT_ID: 'test-only-project',
});
const { setCurrentAccount } = await import('../src/local/db');
const { isNetworkError } = await import('../src/local/connectivity');
const { driveToken, hasDriveAccess, onDriveAccessElsewhere, setRefreshForTests, DriveAuthError, RefreshFailed, RefreshTimeout } = await import('../src/cloud/auth');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const KEY = 'aidraft.google.tokens';
type T = { access: string; exp: number; refresh?: string; uid?: string };
const store = (t: T | null) => (t ? localStorage.setItem(KEY, JSON.stringify(t)) : localStorage.removeItem(KEY));
const stored = (): T | null => JSON.parse(localStorage.getItem(KEY) ?? 'null') as T | null;
const expired = (uid: string, refresh: string): T => ({ access: `old-${uid}`, exp: Date.now() - 1000, refresh, uid });

type Answer = { access_token?: string; expires_in?: number; error?: string };
let calls: { body: string; signal: boolean }[] = [];
/** The endpoint answers when `release` is called (or never). */
function gated() {
  let release!: (a: Answer) => void;
  const answer = new Promise<Answer>((r) => (release = r));
  setRefreshForTests(async (_url, init) => {
    calls.push({ body: String(init.body), signal: init.signal instanceof AbortSignal });
    return new Response(JSON.stringify(await answer));
  }, 5000);
  return release;
}
const settle = async <V>(p: Promise<V>) => p.then((v) => ({ ok: v as unknown }), (e: unknown) => ({ err: (e as Error).constructor.name }));
const tick = () => new Promise((r) => setTimeout(r, 10));

// 1. Concurrent requests share one refresh; the new token is stored for the same account
setCurrentAccount('uA');
store(expired('uA', 'rA'));
calls = [];
let release = gated();
const p1 = settle(driveToken());
const p2 = settle(driveToken(true));
await tick();
release({ access_token: 'new-A', expires_in: 3600 });
eq('shared: two requests, one refresh, both get the new token', [await p1, await p2, calls.length], [{ ok: 'new-A' }, { ok: 'new-A' }, 1]);
eq('shared: the refresh names its refresh token and can be aborted', [calls[0].body.includes('refresh_token=rA'), calls[0].signal], [true, true]);
eq('shared: stored for the same account, refresh token kept', [stored()?.access, stored()?.uid, stored()?.refresh], ['new-A', 'uA', 'rA']);

// 2. A stuck refresh ends at its deadline (not as "offline"); the next request starts a new one
store(expired('uA', 'rA'));
calls = [];
let aborted = false;
setRefreshForTests((_url, init) => {
  init.signal?.addEventListener('abort', () => (aborted = true), { once: true });
  return new Promise(() => undefined); // never answers, ignores the abort
}, 100);
const t0 = Date.now();
const stuck = await driveToken().then(
  () => null,
  (e: unknown) => e,
);
const took = Date.now() - t0;
eq('deadline: a stuck refresh ends with RefreshTimeout (request aborted), not an offline error, tokens kept', [
  stuck instanceof RefreshTimeout && aborted,
  took < 1000,
  isNetworkError(stuck),
  stored()?.access,
], [true, true, false, 'old-uA']);
release = gated();
const again = settle(driveToken());
await tick();
release({ access_token: 'new-A2', expires_in: 3600 });
eq('deadline: the next request refreshes again', [await again, calls.length], [{ ok: 'new-A2' }, 1]);

// 3. Another account signed in while the refresh ran: its tokens stay, the late token is dropped
store(expired('uA', 'rA'));
release = gated();
let late = settle(driveToken());
await tick();
setCurrentAccount('uB');
store({ access: 'tok-B', exp: Date.now() + 3_600_000, refresh: 'rB', uid: 'uB' });
release({ access_token: 'late-A', expires_in: 3600 });
eq('late: account switched – DriveAuthError, B tokens untouched', [await late, stored()?.access, stored()?.uid], [{ err: 'DriveAuthError' }, 'tok-B', 'uB']);

// 4. … and a late "revoked" answer deletes nothing of B's
setCurrentAccount('uA');
store(expired('uA', 'rA'));
release = gated();
late = settle(driveToken());
await tick();
setCurrentAccount('uB');
store({ access: 'tok-B', exp: Date.now() + 3_600_000, refresh: 'rB', uid: 'uB' });
release({ error: 'invalid_grant' });
eq('late: a revoked answer after the switch – B tokens untouched', [await late, stored()?.access], [{ err: 'DriveAuthError' }, 'tok-B']);

// 5. Signed out while the refresh ran: nothing is stored again
setCurrentAccount('uA');
store(expired('uA', 'rA'));
release = gated();
late = settle(driveToken());
await tick();
store(null);
release({ access_token: 'late-A', expires_in: 3600 });
eq('late: signed out meanwhile – nothing stored', [await late, stored()], [{ err: 'DriveAuthError' }, null]);

// 6. The same account signed in again (new refresh token): its new, valid token is used, not an error
store(expired('uA', 'rA'));
release = gated();
late = settle(driveToken());
await tick();
store({ access: 'fresh-A', exp: Date.now() + 3_600_000, refresh: 'rA2', uid: 'uA' });
release({ access_token: 'late-A', expires_in: 3600 });
eq('late: same account signed in again – its new token, stored as is', [await late, stored()?.access, stored()?.refresh], [{ ok: 'fresh-A' }, 'fresh-A', 'rA2']);

// 6b. … and the old refresh token, revoked by that sign-in, answers invalid_grant: the new tokens stay
store(expired('uA', 'rA'));
release = gated();
late = settle(driveToken());
await tick();
store({ access: 'fresh-A', exp: Date.now() + 3_600_000, refresh: 'rA2', uid: 'uA' });
release({ error: 'invalid_grant' });
eq('late: revoked old refresh after signing in again – the new tokens are used and kept', [await late, stored()?.access, stored()?.refresh], [{ ok: 'fresh-A' }, 'fresh-A', 'rA2']);

// 6c. Signed in again, but that token runs out within a minute: refreshed with the new refresh token
store(expired('uA', 'rA'));
let gate = gated();
const bodies: string[] = [];
setRefreshForTests(async (_url, init) => {
  const body = String(init.body);
  bodies.push(body);
  if (body.includes('refresh_token=rA&') || body.endsWith('refresh_token=rA')) {
    await new Promise<void>((r) => (gate = () => r()));
    return new Response(JSON.stringify({ access_token: 'late-A', expires_in: 3600 }));
  }
  return new Response(JSON.stringify({ access_token: 'from-rA2', expires_in: 3600 }));
}, 5000);
late = settle(driveToken());
await tick();
store({ access: 'short-A', exp: Date.now() + 30_000, refresh: 'rA2', uid: 'uA' });
gate({});
eq('late: the new sign-in about to expire – refreshed with its own refresh token', [await late, stored()?.access, stored()?.refresh, bodies.length], [{ ok: 'from-rA2' }, 'from-rA2', 'rA2', 2]);

// 7. A passing error (Google busy, an unreadable answer): no sign-in prompt, the tokens stay
for (const [what, answer] of [
  ['temporarily_unavailable', () => new Response(JSON.stringify({ error: 'temporarily_unavailable' }))],
  ['an unreadable answer', () => new Response('<html>Bad gateway</html>', { status: 502 })],
] as const) {
  store(expired('uA', 'rA'));
  setRefreshForTests(async () => answer(), 5000);
  const r = await driveToken().then(() => null, (e: unknown) => e);
  eq(`passing error (${what}): RefreshFailed, no sign-in prompt, tokens kept`, [r instanceof RefreshFailed, r instanceof DriveAuthError, stored()?.refresh], [true, false, 'rA']);
}
// … a network failure stays one (the outbox waits for the connection)
store(expired('uA', 'rA'));
setRefreshForTests(async () => {
  throw new TypeError('Failed to fetch');
}, 5000);
const net = await driveToken().then(() => null, (e: unknown) => e);
eq('network failure: recognised as offline, tokens kept', [isNetworkError(net), stored()?.refresh], [true, 'rA']);
// … an error that means the access is gone (a wrong client) asks to sign in, the tokens stay
store(expired('uA', 'rA'));
setRefreshForTests(async () => new Response(JSON.stringify({ error: 'invalid_client' })), 5000);
const cl = await driveToken().then(() => null, (e: unknown) => e);
eq('invalid_client: sign in again, tokens not deleted', [cl instanceof DriveAuthError, stored()?.refresh], [true, 'rA']);

// 8. Revoked (the tokens it started from): deleted – sign in again
store(expired('uA', 'rA'));
release = gated();
late = settle(driveToken());
await tick();
release({ error: 'invalid_grant' });
eq('revoked: the same tokens are deleted', [await late, stored()], [{ err: 'DriveAuthError' }, null]);
eq('revoked: the error asks to sign in again', new DriveAuthError().message.includes('přihlásit'), true);

// 9. A 401 to a token that another request has already replaced: the newer token, no second refresh
store({ access: 'tok-new', exp: Date.now() + 3_600_000, refresh: 'rA', uid: 'uA' });
calls = [];
release = gated();
const newer = await settle(driveToken(true, 'tok-old'));
const same = settle(driveToken(true, 'tok-new'));
await tick();
release({ access_token: 'tok-newer', expires_in: 3600 });
eq('401: a token already replaced -> the newer one, no refresh; the current one rejected -> refreshed', [newer, await same, calls.length], [{ ok: 'tok-new' }, { ok: 'tok-newer' }, 1]);

// 10. #706: another window gave the account access to Drive, or it lost it there – told; new tokens alone are not
{
  type Ev = { key: string | null; oldValue: string | null; newValue: string | null };
  let told = 0;
  let hear: (e: Ev) => void = () => undefined;
  const add = window.addEventListener;
  window.addEventListener = ((_t: string, fn: (e: Ev) => void) => (hear = fn)) as unknown as typeof add;
  onDriveAccessElsewhere(() => told++);
  window.addEventListener = add;
  const SIGNED = 'aidraft.cloud.signedIn';
  /** What another window wrote: stored first, then told (as browsers do). */
  const wrote = (before: T | null, after: T | null, key = KEY) => {
    told = 0;
    store(after);
    hear({ key, oldValue: before && JSON.stringify(before), newValue: after && JSON.stringify(after) });
    return told;
  };
  const web = (uid: string, ms: number): T => ({ access: 'test-only', exp: Date.now() + ms, uid });
  const desk = (uid: string, ms: number): T => ({ ...web(uid, ms), refresh: 'test-only-refresh' });
  setCurrentAccount('uA');
  localStorage.setItem(SIGNED, '1');
  eq('#706 Drive connected in another window: told, the access is here', [wrote(null, web('uA', 3_500_000)), hasDriveAccess()], [1, true]);
  eq('#706 … lost there: told', [wrote(desk('uA', 3_500_000), null), hasDriveAccess()], [1, false]);
  eq('#706 … given again after it ran out: told', wrote(web('uA', -1000), web('uA', 3_500_000)), 1);
  eq('#706 the hourly refresh: not told', [wrote(desk('uA', -1000), desk('uA', 3_600_000)), wrote(web('uA', 600_000), web('uA', 3_500_000))], [0, 0]);
  eq('#706 another account’s tokens, another key: not told', [wrote(null, web('uB', 3_500_000)), wrote(null, web('uA', 3_500_000), 'aidraft.settings')], [0, 0]);
  localStorage.removeItem(SIGNED);
  eq('#706 signed out there: Firebase tells it, not this', wrote(desk('uA', 3_500_000), null), 0);
  setCurrentAccount(null);
  localStorage.setItem(SIGNED, '1');
  eq('#706 nobody signed in here: not told', wrote(null, web('uA', 3_500_000)), 0);
  localStorage.removeItem(SIGNED);
}

setRefreshForTests(null);
localStorage.removeItem(KEY);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
