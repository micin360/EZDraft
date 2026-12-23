/**
 * The workspace part of the status bar (issue #85, D-088): a short summary for the workspaces whose
 * numbers are not the script's – Beat Board, Bible, Natáčení, Rozpočet, Záběry, Rešerše. The Editor, the Nástěnka and
 * the Export show the script's own counters (pages, scenes, runtime). Pure: tested in Node.
 */
import { budgetLines, formatMoney, shootingDayCount, summarize } from './budget';
import { bankScenes } from './schedule';
import { orphanShots, shotsOf } from './shots';
import { researchOf } from './research';
import type { SceneInfo } from './scenes';
import type { Project } from './types';
import type { Layout } from './workspaces';

/** Czech plural: 1 / 2–4 / 0, 5+. */
export function plural(n: number, one: string, few: string, many: string): string {
  return `${n} ${pluralForm(n, one, few, many)}`;
}

/** Only the form that goes with `n` (the number written by the caller, e.g. „1 234 slov“). */
export function pluralForm(n: number, one: string, few: string, many: string): string {
  return n === 1 ? one : n >= 2 && n <= 4 ? few : many;
}

/** The text of the workspace summary; '' = the layout shows the script counters instead. */
export function workspaceStatus(l: Layout, p: Project, scenes: SceneInfo[]): string {
  switch (l) {
    case 'beats': {
      const b = p.beatBoard;
      return [plural(b.beats.length, 'beat', 'beaty', 'beatů'), plural(b.acts.length, 'akt', 'akty', 'aktů'), plural(b.lanes.length, 'linka', 'linky', 'linek')].join(' · ');
    }
    case 'bible': {
      const n = (k: string) => p.bible.entities.filter((e) => e.kind === k).length;
      return [plural(n('character'), 'postava', 'postavy', 'postav'), plural(n('location'), 'lokace', 'lokace', 'lokací'), plural(n('prop'), 'rekvizita', 'rekvizity', 'rekvizit')].join(' · ');
    }
    case 'schedule': {
      const planned = scenes.length - bankScenes(scenes, p.schedule).length;
      return `${plural(p.schedule.days.length, 'natáčecí den', 'natáčecí dny', 'natáčecích dnů')} · naplánováno ${planned} z ${plural(scenes.length, 'scény', 'scén', 'scén')}`;
    }
    case 'budget': {
      const lines = budgetLines(p, scenes);
      const sum = summarize(lines, shootingDayCount(p));
      return `${plural(lines.length, 'položka', 'položky', 'položek')} · celkem ${formatMoney(sum.total, p.budget.currency)}`;
    }
    case 'shots': {
      const shots = shotsOf(p);
      const ids = new Set(scenes.map((s) => s.id));
      const withShots = new Set(shots.map((s) => s.sceneId).filter((id) => ids.has(id))).size;
      const orphans = orphanShots(shots, ids).length;
      const parts = [plural(shots.length, 'záběr', 'záběry', 'záběrů'), `${withShots} z ${plural(scenes.length, 'scény', 'scén', 'scén')} se záběry`];
      if (orphans) parts.push(`${orphans} bez scény`);
      return parts.join(' · ');
    }
    case 'research': {
      const r = researchOf(p);
      return [plural(r.notes.length, 'poznámka', 'poznámky', 'poznámek'), plural(r.refs.length, 'zdroj', 'zdroje', 'zdrojů'), plural(r.cites.length, 'citace ve scénáři', 'citace ve scénáři', 'citací ve scénáři')].join(' · ');
    }
    default:
      return '';
  }
}
