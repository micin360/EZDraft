/**
 * The script's status of projects as this device last saw them (#348, D-174, Q3): the Hub shows it at the
 * project and filters by it. Only a memory of the device (settings, never a project or the cloud): a project
 * opened on another device shows its status here after it is opened here once. Pure (no DOM).
 *
 * Key = the project's location (`local:…`, `drive:…` – locKeyOf) or `share:<pid>` for a shared project.
 */
import { cleanShortText } from './shorttext';

export interface HubStatus {
  /** The status' name and colour. */
  n: string;
  c: string;
}

/** At most this many projects remembered (the oldest entry goes first). */
export const HUB_STATUS_MAX = 500;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

function clean(v: unknown): HubStatus | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const n = typeof r.n === 'string' ? cleanShortText(r.n, 40) : '';
  const c = typeof r.c === 'string' && COLOR_RE.test(r.c) ? r.c.toLowerCase() : '#9a9ca8';
  return n ? { n, c } : null;
}

/** The stored map, validated (a damaged value = nothing remembered). */
export function parseHubStatus(raw: string): Record<string, HubStatus> | undefined {
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const out: Record<string, HubStatus> = {};
    let n = 0;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (n >= HUB_STATUS_MAX) break;
      if (!k || k.length > 2000 || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const s = clean(x);
      if (!s) continue;
      out[k] = s;
      n++;
    }
    return out;
  } catch {
    return undefined;
  }
}

/** The map with a project's status set (null = none – the entry goes); the same object when nothing changed. */
export function withHubStatus(map: Record<string, HubStatus>, key: string, s: HubStatus | null): Record<string, HubStatus> {
  const cur = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  const next = s ? clean(s) : null;
  if ((!cur && !next) || (cur && next && cur.n === next.n && cur.c === next.c)) return map;
  const out = { ...map };
  delete out[key];
  if (next) out[key] = next;
  // The newest last: the oldest entries go when there are too many.
  const keys = Object.keys(out);
  for (const k of keys.slice(0, Math.max(0, keys.length - HUB_STATUS_MAX))) delete out[k];
  return out;
}

/**
 * The key of a project's status as an account sees it (#606): files of this device are everyone's; a shared or Drive
 * project's belongs to whoever opened it (`who` = `personSlot`, '' = the keys as before).
 */
export const statusKey = (who: string, key: string): string => (who && !key.startsWith('local:') ? `${who}|${key}` : key);

/** The statuses `who` may see, by the projects' plain keys. */
export function statusesOf(map: Record<string, HubStatus>, who: string): Record<string, HubStatus> {
  const out: Record<string, HubStatus> = {};
  for (const [k, s] of Object.entries(map)) {
    if (k.startsWith('local:') || (!who && /^(drive|share):/.test(k))) out[k] = s;
    else if (who && k.startsWith(`${who}|`)) out[k.slice(who.length + 1)] = s;
  }
  return out;
}

/** The distinct status names remembered (for the Hub's filter), sorted. */
export function hubStatusNames(map: Record<string, HubStatus>): string[] {
  return [...new Set(Object.values(map).map((s) => s.n))].sort((a, b) => a.localeCompare(b, 'cs'));
}
