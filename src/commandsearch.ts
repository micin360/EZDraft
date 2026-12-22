/**
 * Fuzzy search of the command palette (#302) – Fuse.js (Apache-2.0), loaded only with the palette.
 * Diacritics and case never matter („ulozit“ finds „Uložit“); a name starting with the typed text, or a word
 * of it, goes up; recently used commands go up. Help topics are searched the same way.
 */
import Fuse, { type IFuseOptions } from 'fuse.js';
import { labelKey, type Command } from './commands';

/** One help topic: a title, its text (lines) and words to find it by. */
export interface HelpTopic {
  readonly id: string;
  readonly title: string;
  readonly lines: readonly string[];
  readonly keywords?: string;
}

const BASE: IFuseOptions<unknown> = {
  includeScore: true,
  ignoreLocation: true,
  ignoreDiacritics: true,
  threshold: 0.34,
  minMatchCharLength: 1,
};

/** How much a name that starts with the query (or has a word starting with it) is preferred. */
function prefixBonus(label: string, q: string): number {
  const l = labelKey(label);
  if (l.startsWith(q)) return 0.3;
  if (l.split(/[\s/(–-]+/u).some((w) => w.startsWith(q))) return 0.2;
  return 0;
}

/**
 * The commands for the query, best first. An empty query: the recently used first (newest first), then the
 * others in their order. `recent` = ids, newest first.
 */
export function searchCommands(cmds: readonly Command[], query: string, recent: readonly string[] = []): Command[] {
  const rank = new Map(recent.map((id, i) => [id, i] as const));
  const q = labelKey(query);
  if (!q) {
    const used = cmds.filter((c) => rank.has(c.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    return [...used, ...cmds.filter((c) => !rank.has(c.id))];
  }
  const fuse = new Fuse(cmds, {
    ...BASE,
    keys: [
      { name: 'label', weight: 3 },
      { name: 'keywords', weight: 1.5 },
      { name: 'group', weight: 0.5 },
      { name: 'keys', weight: 0.5 },
    ],
  } as IFuseOptions<Command>);
  const scored = fuse.search(q).map((r, i) => {
    const r0 = rank.get(r.item.id);
    const recentBonus = r0 === undefined ? 0 : 0.15 - r0 * 0.01;
    return { c: r.item, s: (r.score ?? 1) - prefixBonus(r.item.label, q) - recentBonus, i };
  });
  scored.sort((a, b) => a.s - b.s || a.i - b.i);
  return scored.map((x) => x.c);
}

/** The help topics for the query, best first; an empty query = all of them. */
export function searchHelp(topics: readonly HelpTopic[], query: string): HelpTopic[] {
  const q = labelKey(query);
  if (!q) return [...topics];
  const fuse = new Fuse(topics, {
    ...BASE,
    threshold: 0.3,
    keys: [
      { name: 'title', weight: 3 },
      { name: 'keywords', weight: 2 },
      { name: 'lines', weight: 1 },
    ],
  } as IFuseOptions<HelpTopic>);
  const scored = fuse.search(q).map((r, i) => ({ t: r.item, s: (r.score ?? 1) - prefixBonus(r.item.title, q), i }));
  scored.sort((a, b) => a.s - b.s || a.i - b.i);
  return scored.map((x) => x.t);
}
