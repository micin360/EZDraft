/**
 * „Co je nového“ (D-184, issue #362): which versions' notes to show at the start. Only after an update –
 * never at the very first start on a device, nor after going back to an older version. The last version
 * seen is a setting of the device (`aidraft.whatsNew.seen`, D-067); turned off (`aidraft.whatsNew.show`),
 * nothing shows by itself, the command still opens it.
 */
import type { Release } from './releasenotes';

const VERSION_RE = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]+))?$/;

/** `[major, minor, patch]` and the pre-release part ('' = a release); null = not a version. */
export function parseVersion(v: string): { core: [number, number, number]; pre: string } | null {
  const m = VERSION_RE.exec(v.trim());
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' } : null;
}

/** < 0, 0, > 0 as semver orders them (a pre-release before its release); null when either isn't a version. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return comparePre(x.pre, y.pre);
}

function comparePre(a: string, b: string): number {
  const xs = a.split('.');
  const ys = b.split('.');
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    if (xs[i] === undefined) return -1;
    if (ys[i] === undefined) return 1;
    const nx = /^\d+$/.test(xs[i]) ? Number(xs[i]) : null;
    const ny = /^\d+$/.test(ys[i]) ? Number(ys[i]) : null;
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx - ny;
    } else if (nx !== null) return -1;
    else if (ny !== null) return 1;
    else if (xs[i] !== ys[i]) return xs[i] < ys[i] ? -1 : 1;
  }
  return 0;
}

/** The notes of the versions after `seen` up to `current`, newest first. */
export function releasesSince(releases: readonly Release[], seen: string, current: string): Release[] {
  return releases
    .filter((r) => (compareVersions(r.version, seen) ?? 0) > 0 && (compareVersions(r.version, current) ?? 1) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version) ?? 0);
}

/**
 * At the start: the notes to show now, and whether to remember `current` as seen. The first start on the
 * device (nothing seen), an unreadable value or a version going back remembers it quietly; turned off
 * remembers it too (turned on later, only versions after it show).
 */
export function startNotes(releases: readonly Release[], current: string, seen: string, show: 'on' | 'off'): { notes: Release[]; remember: boolean } {
  if (seen === current) return { notes: [], remember: false };
  const cmp = compareVersions(current, seen);
  if (!seen || cmp === null || cmp < 0 || show === 'off') return { notes: [], remember: true };
  return { notes: releasesSince(releases, seen, current), remember: true };
}

/** „22. 12. 2026“ from YYYY-MM-DD (anything else as it is). */
export function czechDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${Number(m[3])}. ${Number(m[2])}. ${m[1]}` : iso;
}
