// Writing sprints (#300) – the pure logic: time without pauses, the time / words goals, net words and pages
// across projects (another project only takes a new base), a restart as a pause, the stored values
// validated (anything another app version may have written), the history (newest first, one per sprint,
// capped), the texts and the CSV.
import {
  activeMs,
  addRecord,
  clock,
  dueEnd,
  finish,
  goalText,
  historyCsv,
  HISTORY_MAX,
  measure,
  pagesInEighths,
  pagesText,
  parseActive,
  parseHistory,
  parseLastGoal,
  parseMinutes,
  parseWords,
  pause,
  rebase,
  remainingMs,
  resume,
  signed,
  sprintIn,
  startSprint,
  statusText,
  summaryText,
  totals,
  wake,
  SLEEP_GAP_MS,
  WAKE_GAP_MS,
  type SprintRecord,
} from '../src/sprint';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const MIN = 60000;
const T0 = 1_800_000_000_000;
const m = (key: string, words: number, eighths = 0, title = 'Film') => ({ key, title, words, eighths });

{
  // Input of the dialog
  eq('minutes: 1–240 whole numbers, spaces allowed', ['25', ' 1 ', '240', '0', '241', '2.5', '-3', '', 'abc', '1e2'].map(parseMinutes), [25, 1, 240, null, null, null, null, null, null, null]);
  eq('words: 1–50 000 (a space as a thousands separator)', ['500', '50 000', '50001', '0'].map(parseWords), [500, 50000, null, null]);
}
{
  // Pages in eighths
  eq('pages → eighths: whole pages before the last + its used lines', [pagesInEighths({ pageCount: 1, lastUsed: 0, linesPerPage: 56 }), pagesInEighths({ pageCount: 3, lastUsed: 28, linesPerPage: 56 }), pagesInEighths({ pageCount: 2, lastUsed: 56, linesPerPage: 56 })], [0, 20, 16]);
  eq('no lines per page → 0 (never NaN)', pagesInEighths({ pageCount: 3, lastUsed: 10, linesPerPage: 0 }), 0);
}
{
  // A time sprint: pauses don't count, the time is capped by its length, it ends at its end
  let s = startSprint({ kind: 'time', minutes: 25 }, T0, m('a', 100, 8), 'x1');
  eq('just started: 25:00 left, nothing written', [remainingMs(s, T0), s.words, s.eighths], [25 * MIN, 0, 0]);
  s = pause(s, T0 + 10 * MIN);
  eq('paused: the time stands', [activeMs(s, T0 + 30 * MIN), remainingMs(s, T0 + 30 * MIN)], [10 * MIN, 15 * MIN]);
  eq('pausing twice keeps the first pause', pause(s, T0 + 20 * MIN).pausedAt, T0 + 10 * MIN);
  s = resume(s, T0 + 30 * MIN);
  eq('resumed: the pause is no writing time', [activeMs(s, T0 + 35 * MIN), s.pausedAt], [15 * MIN, null]);
  eq('resuming a running one changes nothing', resume(s, T0 + 40 * MIN), s);
  eq('not due before its end', dueEnd(s, T0 + 44 * MIN), null);
  eq('due at its end (25 min of writing)', dueEnd(s, T0 + 45 * MIN), 'time');
  const r = finish(s, T0 + 50 * MIN, 'time');
  eq('finished later (the app was busy): it ended when its time ran out', [r.ended, r.activeMs, r.end], [T0 + 45 * MIN, 25 * MIN, 'time']);
  eq('a clock in the past never gives negative time', activeMs(startSprint({ kind: 'time', minutes: 5 }, T0, null, 'x'), T0 - 1000), 0);
}
{
  // A words sprint: net words, pages, other projects
  let s = startSprint({ kind: 'words', words: 100 }, T0, m('a', 1000, 40), 'x2');
  s = measure(s, m('a', 1050, 44));
  eq('typing: +50 words, +4 eighths', [s.words, s.eighths], [50, 4]);
  eq('the same numbers again: the same object (nothing to store)', measure(s, m('a', 1050, 44)) === s, true);
  s = measure(s, m('a', 1040, 44));
  eq('deleting counts down', s.words, 40);
  s = measure(s, m('b', 5000, 400, 'Jiný'));
  eq('another project: only a new base (its whole script is not „written“)', [s.words, s.eighths, s.base?.key, s.title], [40, 4, 'b', 'Jiný']);
  s = measure(s, m('b', 5070, 404, 'Jiný'));
  eq('writing in the other project counts on', [s.words, s.eighths], [110, 8]);
  const renamed = measure(s, m('b', 5070, 404, 'Jiný (3)'));
  eq('#522: the same project under its new name (the same numbers) – the history will say the new one', [renamed.title, renamed.words, renamed.base?.key], ['Jiný (3)', 110, 'b']);
  eq('the words goal reached', dueEnd(s, T0), 'words');
  const p = measure(pause(s, T0 + MIN), m('b', 5200, 420, 'Jiný'));
  eq('paused: changes meanwhile are not counted, the base follows', [p.words, p.eighths, p.base?.words], [110, 8, 5200]);
  const lay = measure(measure(startSprint({ kind: 'words', words: 100 }, T0, { ...m('a', 100, 40), layout: 'a4 null' }, 'x9'), { ...m('a', 120, 48), layout: 'a4 {"top":1}' }), { ...m('a', 125, 49), layout: 'a4 {"top":1}' });
  eq('another page layout (fitted, paper size): its pages are not written, the words are', [lay.words, lay.eighths], [25, 1]);
  const rb = rebase(measure(startSprint({ kind: 'words', words: 100 }, T0, m('a', 100, 8), 'x10'), m('a', 110, 8)), m('a', 900, 80));
  eq('rebase (a collaborator\'s changes): taken as the base, not counted', [rb.words, rb.eighths, rb.base?.words, measure(rb, m('a', 905, 80)).words], [10, 0, 900, 15]);
  eq('rebase with the same numbers: the same object', rebase(rb, m('a', 900, 80)) === rb, true);
  eq('resumed: counting from where the script was', measure(resume(p, T0 + 2 * MIN), m('b', 5210, 420, 'Jiný')).words, 120);
  const s0 = startSprint({ kind: 'words', words: 10 }, T0, null, 'x3');
  eq('started without a project: the first measurement is the base', measure(s0, m('a', 900)).words, 0);
  const r = finish(pause(s, T0 + 7 * MIN), T0 + 9 * MIN, 'words');
  eq('a paused sprint ends when it was paused', [r.ended, r.activeMs, r.words], [T0 + 7 * MIN, 7 * MIN, 110]);
}
{
  // Restart: the gap is a pause
  const s = startSprint({ kind: 'time', minutes: 25 }, T0, m('a', 0), 'x4');
  const near = wake({ ...s, seen: T0 + MIN }, T0 + MIN + WAKE_GAP_MS);
  eq('a short gap (a reload): still running', [near.slept, near.sprint.pausedAt], [false, null]);
  const far = wake({ ...s, seen: T0 + 5 * MIN }, T0 + 120 * MIN);
  eq('the app closed for longer: paused since it was last seen', [far.slept, far.sprint.pausedAt, activeMs(far.sprint, T0 + 120 * MIN)], [true, T0 + 5 * MIN, 5 * MIN]);
  const slept = wake({ ...s, seen: T0 + 2 * MIN }, T0 + 2 * MIN + SLEEP_GAP_MS + 1, SLEEP_GAP_MS);
  const throttled = wake({ ...s, seen: T0 + 2 * MIN }, T0 + 3 * MIN, SLEEP_GAP_MS);
  eq('while running: a computer asleep pauses it, a hidden window\'s slow timer (1 min) does not', [slept.slept, slept.sprint.pausedAt, throttled.slept], [true, T0 + 2 * MIN, false]);
  const paused = pause(s, T0 + MIN);
  eq('a paused one stays as it was (also seen later, by another window)', [wake(paused, T0 + 99 * MIN).sprint.pausedAt, wake({ ...paused, seen: T0 + 5 * MIN }, T0 + 99 * MIN).sprint.pausedAt], [T0 + MIN, T0 + MIN]);
  // Its time ran out before the app was closed: due right after the restart.
  const late = wake({ ...s, seen: T0 + 30 * MIN }, T0 + 99 * MIN).sprint;
  eq('ran out before the app was closed: due, ending at its end', [dueEnd(late, T0 + 99 * MIN), finish(late, T0 + 99 * MIN, 'time').ended], ['time', T0 + 25 * MIN]);
}
{
  // Stored values
  const s = measure(startSprint({ kind: 'words', words: 300 }, T0, m('a', 10, 2), 'x5'), m('a', 30, 3));
  eq('a sprint round-trips through its stored JSON', parseActive(JSON.stringify(s)), s);
  const bad = ['', 'x', '[]', 'null', '{}', JSON.stringify({ ...s, goal: { kind: 'time', minutes: 0 } }), JSON.stringify({ ...s, goal: { kind: 'words', words: 1e9 } }), JSON.stringify({ ...s, started: 'now' }), JSON.stringify({ ...s, words: 1.5 }), JSON.stringify({ ...s, pausedAt: -1 }), JSON.stringify({ ...s, id: '' })];
  eq('anything else stored is no sprint', bad.map(parseActive), bad.map(() => null));
  eq('a bad base is dropped (the next measurement is the base)', parseActive(JSON.stringify({ ...s, base: { key: 1 } }))?.base, null);
  eq('a long title is cut', parseActive(JSON.stringify({ ...s, title: 'x'.repeat(1000) }))?.title.length, 300);
  const r = finish(s, T0 + MIN, 'stopped');
  const raw = JSON.stringify([r, { ...r, id: 'y' }, r, { junk: 1 }, 5, { ...r, id: 'z', end: '???' }]);
  eq('the history: valid records, one per id, an unknown end = stopped', parseHistory(raw).map((x) => [x.id, x.end]), [['x5', 'stopped'], ['y', 'stopped'], ['z', 'stopped']]);
  eq('a broken history is empty', [parseHistory('{'), parseHistory('{}'), parseHistory(null)], [[], [], []]);
  eq('the last goal: stored or 25 min', [parseLastGoal(JSON.stringify({ kind: 'words', words: 700 })), parseLastGoal('bad'), parseLastGoal(null)], [{ kind: 'words', words: 700 }, { kind: 'time', minutes: 25 }, { kind: 'time', minutes: 25 }]);
}
{
  // The history
  const rec = (id: string, words: number, ms: number): SprintRecord => ({ id, goal: { kind: 'time', minutes: 25 }, started: T0, ended: T0 + ms, activeMs: ms, words, eighths: 1, end: 'time', title: 'F' });
  let h: SprintRecord[] = [];
  h = addRecord(h, rec('a', 100, 30 * MIN));
  h = addRecord(h, rec('b', 200, 30 * MIN));
  h = addRecord(h, rec('a', 100, 30 * MIN));
  eq('newest first, one per sprint', h.map((r) => r.id), ['a', 'b']);
  eq('totals: words, time, words per hour', totals(h), { sprints: 2, words: 300, activeMs: 60 * MIN, perHour: 300 });
  eq('no words per hour under a minute', totals([rec('c', 50, 1000)]).perHour, 0);
  let big: SprintRecord[] = [];
  for (let i = 0; i < HISTORY_MAX + 5; i++) big = addRecord(big, rec(`r${i}`, 1, MIN));
  eq('capped at HISTORY_MAX, the oldest dropped', [big.length, big[0].id, big[big.length - 1].id], [HISTORY_MAX, `r${HISTORY_MAX + 4}`, 'r5']);
  const csv = historyCsv([{ ...rec('a', 312, 25 * MIN), title: '=HYPERLINK("x")' }]);
  eq('CSV: BOM, header, minutes with a decimal comma, a formula-like title made text', [csv.startsWith('\uFEFFZačátek;Cíl;'), /;25 min;25;312;1;čas vypršel;"'=HYPERLINK/.test(csv)], [true, true]);
}
{
  // Texts
  eq('clock', [clock(0), clock(65000), clock(25 * MIN), clock(3723000), clock(-5)], ['0:00', '1:05', '25:00', '1:02:03', '0:00']);
  eq('signed (a real minus)', [signed(312), signed(-5), signed(0), signed(1234)], ['+312', '−5', '0', `+${(1234).toLocaleString('cs-CZ')}`]);
  eq('pages', [pagesText(3), pagesText(8), pagesText(16), pagesText(40), pagesText(-10), pagesText(0)], ['+3/8 strany', '+1 strana', '+2 strany', '+5 stran', '−1 2/8 strany', '0 stran']);
  eq('goal', [goalText({ kind: 'time', minutes: 45 }), goalText({ kind: 'words', words: 1 }), goalText({ kind: 'words', words: 3 })], ['45 min', '1 slovo', '3 slova']);
  const s = measure(startSprint({ kind: 'words', words: 500 }, T0, m('a', 0), 'x'), m('a', 40));
  eq('status bar: words sprint', statusText(s, T0 + 190000), '⏱ 3:10 · +40 / 500 slov');
  eq('status bar: paused time sprint shows the time left', statusText(pause(startSprint({ kind: 'time', minutes: 15 }, T0, null, 'y'), T0 + MIN), T0 + 5 * MIN), '⏸ 14:00 · 0 slov');
  eq('summary', summaryText({ id: 'a', goal: { kind: 'time', minutes: 25 }, started: T0, ended: T0, activeMs: 25 * MIN, words: 312, eighths: 3, end: 'time', title: '' }), '+312 slov · +3/8 strany · 25:00 · čas vypršel');
}

{
  // #532: the project a sprint counts in, known after a restart too (another key): by its place, not saved by its title
  const s = startSprint({ kind: 'time', minutes: 15 }, T0, { ...m('c', 100, 8, 'TC-dlouhy'), place: 'local:C' }, 'p1');
  eq('the place of its project kept', s.place, 'local:C');
  eq('its project by its place (another key after a restart), not another one with its title', [sprintIn(s, { ...m('x', 5, 0, 'Jiný název'), place: 'local:C' }), sprintIn(s, { ...m('c', 100, 8, 'TC-dlouhy'), place: 'local:A' }), sprintIn(s, m('c', 100, 8, 'TC-dlouhy'))], [true, false, false]);
  const u = startSprint({ kind: 'time', minutes: 15 }, T0, m('a', 1, 0, 'TG-zaloha2'), 'p2');
  eq('not saved: by its title (never an empty one, never a saved project)', [sprintIn(u, m('z', 1, 0, 'TG-zaloha2')), sprintIn(u, m('z', 1, 0, 'Jiný')), sprintIn(u, { ...m('z', 1, 0, 'TG-zaloha2'), place: 'local:X' }), sprintIn({ ...u, title: '' }, m('z', 1, 0, ''))], [true, false, false, false]);
  eq('the sample shown at a start is never its project (not even by its title)', [sprintIn({ ...u, title: 'Ukázkový scénář' }, { ...m('z', 1, 0, 'Ukázkový scénář'), sample: true }), sprintIn(u, { ...m('z', 1, 0, 'TG-zaloha2'), sample: true })], [false, false]);
  const saved = measure(u, { ...m('a', 1, 0, 'TG-zaloha2'), place: 'local:N' });
  eq('saved meanwhile (the same numbers): the place follows', [saved !== u, saved.place], [true, 'local:N']);
  eq('another project opened in its window: the place follows (D-155)', measure(s, { ...m('d', 7, 0, 'Jiný'), place: 'local:D' }).place, 'local:D');
  eq('#532 the run of the app stored with it: read back when it is one', [parseActive(JSON.stringify({ ...s, run: 'a1-b2' }))?.run, parseActive(JSON.stringify({ ...s, run: 'A1<' }))?.run, parseActive(JSON.stringify(s))?.run], ['a1-b2', undefined, undefined]);
  eq('stored and read back; an older stored sprint has none', [parseActive(JSON.stringify(s))?.place, parseActive(JSON.stringify({ ...s, place: undefined }))?.place], ['local:C', '']);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
