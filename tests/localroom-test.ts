// #381: a window opening a local room (?collab=, LocalTransport over BroadcastChannel) waits for the first answer
// to its 'hello' – up to its limit, going on as soon as the answer comes; only the first full state is taken.
// The other windows are stand-ins on the same channel (Node has BroadcastChannel).
import './offline-setup';
import { LOCAL_ANSWER_WAIT_MS, LOCAL_HOST_ANSWER_WAIT_MS, LocalTransport } from '../src/cloud/transport';
import type { TransportHandlers } from '../src/cloud/transport';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');

/** Another window in the room: answers each 'hello' with a full state after `delay` ms. */
function host(room: string, bytes: number[], delay: number) {
  const ch = new BroadcastChannel(`aidraft-collab-${room}`);
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t: string; from: string };
    if (m.t !== 'hello') return;
    setTimeout(() => {
      try {
        ch.postMessage({ t: 'state', from: `host-${bytes[0]}`, to: m.from, u: b64(bytes) });
      } catch {
        /* closed by the test */
      }
    }, delay);
  };
  return ch;
}

/** Starts a LocalTransport; resolves with the time start took, the updates it was given and its statuses. */
async function join(room: string, answerWaitMs: number) {
  const updates: number[][] = [];
  const from: (string | undefined)[] = [];
  const statuses: string[] = [];
  const h: TransportHandlers = { update: (u, by) => (updates.push([...u]), void from.push(by)), peers: () => undefined, status: (s) => void statuses.push(s) };
  const t = new LocalTransport(room, { answerWaitMs });
  const t0 = Date.now();
  await t.start(h, () => new Uint8Array());
  return { t, ms: Date.now() - t0, updates, statuses, from };
}

{
  const other = host('odkoho', [1, 2, 3], 0);
  const r = await join('odkoho', 5_000);
  other.postMessage({ t: 'update', from: 'okno-2', u: b64([4]) });
  for (let i = 0; i < 100 && r.updates.length < 2; i++) await wait(10);
  eq('#817 a change says whose it is', [r.updates, r.from.at(-1)], [[[1, 2, 3], [4]], 'okno-2']);
  await r.t.stop();
  other.close();
}

eq('limits: a joining window waits up to 3 s, the host up to 400 ms', [LOCAL_ANSWER_WAIT_MS, LOCAL_HOST_ANSWER_WAIT_MS], [3000, 400]);

{
  // The host answers late (600 ms – later than the old fixed 400 ms): its document is taken.
  const other = host('pozde', [1, 2, 3], 600);
  const r = await join('pozde', 10_000);
  eq('late answer (600 ms): the host\'s document is taken, then online', [r.updates, r.statuses, r.ms >= 550], [[[1, 2, 3]], ['online'], true]);
  eq('late answer: it went on with the answer, not after the limit', r.ms < 10_000, true);
  await r.t.stop();
  other.close();
}
{
  // Nobody in the room: start ends after the limit, with nothing taken.
  const r = await join('prazdna', 300);
  eq('empty room: ends after the limit, nothing taken', [r.ms >= 290, r.updates, r.statuses], [true, [], ['online']]);
  await r.t.stop();
}
{
  // Two windows answer: only the first full state is taken (a second copy would duplicate the document).
  const a = host('dve', [7], 50);
  const b = host('dve', [8], 250);
  const r = await join('dve', 3000);
  await wait(500);
  eq('two answers: only the first one is taken', r.updates, [[7]]);
  await r.t.stop();
  a.close();
  b.close();
}
{
  // An answer at once with a long limit: start goes on with it and never waits for the limit.
  const other = host('hned', [5], 0);
  const r = await join('hned', 20_000);
  eq('answer at once: start ends right after it, not after the limit', [r.updates, r.ms < 10_000], [[[5]], true]);
  await r.t.stop();
  other.close();
}
{
  // An answer after the limit is not taken (the window went on without the room's document).
  const other = host('po-limitu', [4], 600);
  const r = await join('po-limitu', 200);
  await wait(800);
  eq('answer after the limit: not taken', [r.updates, r.ms < 600], [[], true]);
  await r.t.stop();
  other.close();
}
{
  // A full state for another window is not this window's answer: the wait goes on to the right one.
  const ch = new BroadcastChannel('aidraft-collab-cizi');
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t: string; from: string };
    if (m.t !== 'hello') return;
    ch.postMessage({ t: 'state', from: 'host-x', to: 'jine-okno', u: b64([9]) });
    setTimeout(() => ch.postMessage({ t: 'state', from: 'host-x', to: m.from, u: b64([6]) }), 100);
  };
  const r = await join('cizi', 3000);
  eq('a state for another window: not taken, the right one is', r.updates, [[6]]);
  await r.t.stop();
  ch.close();
}
{
  // A window still waiting for the room's document does not answer another's hello (its empty document would be
  // taken as the room's); once it has gone on, it does.
  const ch = new BroadcastChannel('aidraft-collab-soubeh');
  const answers: string[] = [];
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t: string; to?: string };
    if (m.t === 'state' && m.to === 'jine-okno') answers.push('state');
  };
  const joining = join('soubeh', 400);
  await wait(100);
  ch.postMessage({ t: 'hello', from: 'jine-okno' });
  await wait(100);
  const whileWaiting = answers.length;
  const r = await joining;
  ch.postMessage({ t: 'hello', from: 'jine-okno' });
  for (let k = 0; k < 50 && !answers.length; k++) await wait(20);
  eq('while waiting itself: no answer to another hello; afterwards: answered', [whileWaiting, answers.length], [0, 1]);
  await r.t.stop();
  ch.close();
}
{
  // Stopped while waiting: start ends at once, not online, no presence timer left running.
  const statuses: string[] = [];
  const t = new LocalTransport('zastaveno', { answerWaitMs: 20_000 });
  const t0 = Date.now();
  const started = t.start({ update: () => undefined, peers: () => undefined, status: (s) => void statuses.push(s) }, () => new Uint8Array());
  await wait(50);
  await t.stop();
  await started;
  eq('stopped while waiting: start ends at once, not online', [Date.now() - t0 < 10_000, statuses], [true, []]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
