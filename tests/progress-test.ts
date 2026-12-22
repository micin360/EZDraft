// Progress reports and writing reminders (#357, D-182): words per day counted as a sprint counts (another project =
// a new base, a collaborator's changes not mine), periods, the report's text (the script now and since the last
// report, my writing, the team's activity from the project's data), the stored values cleaned, and when the
// reminder is due (days, time, goal, once a day, snoozed an hour).
import './offline-setup';
import { newMessage, sendMessage, deleteMessage } from '../src/chat';
import {
  dayKey,
  DEFAULT_REMINDER,
  measureDaily,
  parseDaily,
  parseReminder,
  parseReminderState,
  parseSnaps,
  periodRange,
  rebaseDaily,
  reminderDue,
  reminderShown,
  reminderSnoozed,
  reminderText,
  reportText,
  teamActivity,
  wordsBetween,
  wordsToday,
  type DailyLog,
} from '../src/progress';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const project = (): Project => normalizeProject(JSON.parse(JSON.stringify(newProject([B('s1', 'scene', 'INT. BYT – NOC'), B('a1', 'action', 'Petr vejde.')]))));
const at = (d: number, h = 12, m = 0) => new Date(2026, 11, d, h, m).getTime();

// ---- words per day
{
  let log: DailyLog = { days: {}, base: null };
  log = measureDaily(log, { key: 'A', words: 100 }, at(21));
  eq('the first numbers only take the base', [log.days, log.base], [{}, { key: 'A', words: 100 }]);
  log = measureDaily(log, { key: 'A', words: 160 }, at(21));
  log = measureDaily(log, { key: 'A', words: 150 }, at(21));
  eq('the net change is today’s', wordsToday(log, at(21)), 50);
  log = measureDaily(log, { key: 'B', words: 5000 }, at(21));
  eq('another project: a new base, nothing counted', wordsToday(log, at(21)), 50);
  log = rebaseDaily(log);
  log = measureDaily(log, { key: 'B', words: 7000 }, at(21));
  eq('a collaborator’s changes are not mine', wordsToday(log, at(21)), 50);
  log = measureDaily(log, { key: 'B', words: 7030 }, at(22, 9));
  eq('another day counts apart', [wordsToday(log, at(22)), wordsBetween(log, at(21), at(22))], [30, 80]);
  const same = measureDaily(log, { key: 'B', words: 7030 }, at(22));
  eq('no change: the same object (nothing stored)', same === log, true);
  const stored = parseDaily(JSON.parse(JSON.stringify({ days: { ...log.days, bad: 5, '2026-12-01': 'x' }, base: log.base })));
  eq('stored: days kept, junk out, the base never (it belongs to its run)', [stored.days, stored.base], [{ '2026-12-22': 30, '2026-12-21': 50 }, null]);
  eq('a local day', dayKey(at(5, 23, 59)), '2026-12-05');
}

// ---- periods
{
  const now = at(24, 15);
  eq('today', periodRange('today', now), { from: at(24, 0), to: now });
  eq('this week (from Monday)', periodRange('week', now).from, at(21, 0));
  eq('the last 7 days', periodRange('last7', now).from, at(18, 0));
  eq('custom (a wrong one = today)', [periodRange('custom', now, { from: 5, to: 9 }), periodRange('custom', now, { from: 9, to: 5 }).from], [{ from: 5, to: 9 }, at(24, 0)]);
}

// ---- the report
{
  const p = project();
  p.meta.title = 'Film';
  sendMessage(p, newMessage({ n: 'Jana' }, 'a', at(21), 'c1')!);
  sendMessage(p, newMessage({ n: 'Petr' }, 'b', at(22), 'c2')!);
  sendMessage(p, newMessage({ n: 'Jana' }, 'c', at(22), 'c3')!);
  sendMessage(p, newMessage({ n: 'Jana' }, 'mimo', at(10), 'c4')!);
  sendMessage(p, newMessage({ n: 'Petr' }, 'smazaná', at(22), 'c5')!);
  deleteMessage(p, 'c5');
  sendMessage(p, newMessage({ n: 'Petr' }, 'Přehled', at(22), 'rep-2026-W52', null, 'report')!);
  p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 1, quote: 'P', tag: '', text: 'x', author: 'Eva', created: new Date(at(22)).toISOString(), draft: '', resolved: false, replies: [{ id: 'r1', author: 'Petr', text: 'y', created: new Date(at(23)).toISOString() }] });
  const t = teamActivity(p, at(21, 0), at(24, 0));
  eq('team: messages by author (not deleted, not automatic, in the period), notes, replies', [[...t.chat], t.notes, t.replies, t.tasks], [[['Jana', 2], ['Petr', 1]], 1, 1, 0]);
  const log: DailyLog = { days: { '2026-12-21': 300, '2026-12-22': 200, '2026-12-01': 999 }, base: null };
  const sprints = [{ id: 's', goal: { kind: 'time' as const, minutes: 25 }, started: at(22, 10), ended: at(22, 10, 25), activeMs: 25 * 60000, words: 120, eighths: 3, end: 'time' as const, title: 'Film' }];
  const text = reportText({ title: 'Film', from: at(21, 0), to: at(24, 15), now: { at: 1, pages: 12, scenes: 5, words: 2400, open: 3 }, prev: { at: at(14), pages: 10, scenes: 5, words: 2000, open: 4 }, mine: { daily: log, sprints }, project: p });
  const lines = text.split('\n');
  eq('the report’s lines', lines, [
    `Přehled postupu – Film · ${new Date(at(21)).toLocaleDateString('cs-CZ')} – ${new Date(at(24)).toLocaleDateString('cs-CZ')}`,
    `Scénář: 12 stran · 5 scén · 2\u00a0400 slov (od přehledu ${new Date(at(14)).toLocaleDateString('cs-CZ')}: +2 str., ±0 scén, +400 slov)`,
    'Moje psaní v tomto zařízení: +500 slov · 1 sprint (25 min, +3/8 str.)',
    'Tým: zprávy v chatu 3 (Jana 2, Petr 1) · nové poznámky 1 · komentáře a odpovědi 1 · nové úkoly 0',
    'Otevřené poznámky: 3',
  ]);
  const team = reportText({ title: '', from: at(21, 0), to: at(21, 23), now: { at: 1, pages: 1, scenes: 1, words: 1, open: 0 }, project: p });
  eq('the team’s report (the weekly one): no writing of mine, one day', team.split('\n').slice(0, 3), [`Přehled postupu – Bez názvu · ${new Date(at(21)).toLocaleDateString('cs-CZ')}`, 'Scénář: 1 strana · 1 scéna · 1 slovo', 'Tým: zprávy v chatu 1 (Jana 1) · nové poznámky 0 · komentáře a odpovědi 0 · nové úkoly 0']);
  eq('snapshots cleaned', parseSnaps({ a: { at: 1, pages: 2, scenes: 3, words: 4, open: 5 }, b: { at: -1 }, __proto__: {} }), { a: { at: 1, pages: 2, scenes: 3, words: 4, open: 5 } });
}

// ---- the reminder
{
  const prefs = { on: true, days: [1, 2, 3, 4, 5], time: '18:00', goal: 500 };
  const fresh = { shown: '', snooze: 0 };
  eq('off by default', [parseReminder(null).on, DEFAULT_REMINDER.on], [false, false]);
  eq('stored values cleaned', parseReminder({ on: true, days: [7, 1, 1, 9], time: '25:00', goal: 0 }), { on: true, days: [1, 7], time: '18:00', goal: 500 });
  eq('a state cleaned', parseReminderState({ shown: 'x', snooze: -5 }), { shown: '', snooze: 0 });
  // 22 Dec 2026 is a Tuesday.
  eq('before the time: no', reminderDue(at(22, 17, 59), prefs, fresh, 0), false);
  eq('after it on a chosen day, the goal not met: yes', reminderDue(at(22, 18, 0), prefs, fresh, 120), true);
  eq('the goal met: no', reminderDue(at(22, 19), prefs, fresh, 500), false);
  eq('another day of the week: no (Saturday)', reminderDue(at(26, 19), prefs, fresh, 0), false);
  eq('off: no', reminderDue(at(22, 19), { ...prefs, on: false }, fresh, 0), false);
  eq('shown today: not again', reminderDue(at(22, 20), prefs, reminderShown(at(22, 18)), 0), false);
  eq('… but tomorrow again', reminderDue(at(23, 18, 30), prefs, reminderShown(at(22, 18)), 0), true);
  const snoozed = reminderSnoozed(at(22, 18));
  eq('snoozed: not within the hour, again after it', [reminderDue(at(22, 18, 30), prefs, snoozed, 0), reminderDue(at(22, 19, 1), prefs, snoozed, 0)], [false, true]);
  eq('the text', reminderText(120, 500), 'Čas psát – dnes zatím 120 / 500 slov.');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
