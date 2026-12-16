/**
 * Layer (heat map) under the acts of the Beat Board timeline (#162) – pure logic. The story time is cut
 * into windows; each window gets a value from data the project already has, and a strength 0–1 (the
 * value against the strongest window). Nothing is saved.
 */
import type { BeatBoardData } from './types';
import type { SceneInfo } from './scenes';
import { cardTypeOf, fmtMin, totalLength, type SceneSpan } from './story';
import { shownLinks } from './links';
import { beatPace, paceIndex, type ScriptTimes } from './pacing';

export type LayerKind = 'none' | 'density' | 'character' | 'pace';
export const LAYER_KINDS: LayerKind[] = ['none', 'density', 'character', 'pace'];

export interface HeatCell {
  start: number;
  end: number;
  value: number;
  /** value / the strongest window (0–1) */
  strength: number;
  /** Words for the tooltip, e.g. "3 kartičky, 1 dějový zlom, 2 vazby". */
  text: string;
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Windows of `size` minutes over the timeline (the last one may be shorter). */
export function windows(b: BeatBoardData, size: number): { start: number; end: number }[] {
  const total = totalLength(b);
  if (total <= 0 || size <= 0) return [];
  const out: { start: number; end: number }[] = [];
  for (let t = 0; t < total - 1e-9; t += size) out.push({ start: r2(t), end: r2(Math.min(total, t + size)) });
  return out;
}

function finish(cells: Omit<HeatCell, 'strength'>[]): HeatCell[] {
  const max = Math.max(0, ...cells.map((c) => c.value));
  return cells.map((c) => ({ ...c, value: r2(c.value), strength: max > 0 ? c.value / max : 0 }));
}

/**
 * Density of the story: every card in the window counts 1 (a turning point 2), every link (D-111) 1 at
 * the start of each of its cards. A card of no length counts in the window of its start.
 */
export function densityLayer(b: BeatBoardData, size: number): HeatCell[] {
  const ws = windows(b, size);
  const byId = new Map(b.beats.map((x) => [x.id, x]));
  const links = shownLinks(b);
  return finish(
    ws.map((w, i) => {
      const last = i === ws.length - 1;
      const inWin = (t: number) => t >= w.start - 1e-9 && (t < w.end - 1e-9 || (last && t <= w.end + 1e-9));
      const cards = b.beats.filter((x) => (x.length > 0 ? overlap(x.start, x.start + x.length, w.start, w.end) > 1e-9 : inWin(x.start)) || (x.length > 0 && last && x.start >= w.end));
      const turns = cards.filter((x) => cardTypeOf(b, x.id) === 'turn').length;
      let ends = 0;
      for (const l of links) for (const id of [l.from, l.to]) if (id && byId.has(id) && inWin(byId.get(id)!.start)) ends++;
      const value = cards.length + turns + ends;
      const parts = [plural(cards.length, 'kartička', 'kartičky', 'kartiček')];
      if (turns) parts.push(plural(turns, 'dějový zlom', 'dějové zlomy', 'dějových zlomů'));
      if (ends) parts.push(plural(ends, 'konec vazby', 'konce vazeb', 'konců vazeb'));
      return { ...w, value, text: parts.join(', ') };
    }),
  );
}

/** Characters who speak in the script, most scenes first (then alphabetically). */
export function characters(scenes: readonly SceneInfo[]): string[] {
  const n = new Map<string, number>();
  for (const s of scenes) for (const c of s.characters) n.set(c, (n.get(c) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'cs')).map(([c]) => c);
}

/** Presence of a character: the share of the window covered by scenes in which they speak (script row). */
export function characterLayer(b: BeatBoardData, size: number, spans: readonly SceneSpan[], name: string): HeatCell[] {
  return finish(
    windows(b, size).map((w) => {
      let cover = 0;
      const labels: string[] = [];
      for (const s of spans) {
        if (!s.scene.characters.includes(name)) continue;
        const o = overlap(s.start, s.start + s.length, w.start, w.end);
        if (o <= 1e-9) continue;
        cover += o;
        labels.push(s.scene.label);
      }
      const share = w.end > w.start ? Math.min(1, cover / (w.end - w.start)) : 0;
      return { ...w, value: share, text: labels.length ? `${name}: sc. ${labels.join(', ')} (${Math.round(share * 100)} % úseku)` : `${name}: není ve scéně` };
    }),
  );
}

/**
 * Pace deviation (#160): cards whose pace is off the plan, by how much (length: share of the plan,
 * at most 1; place: the difference × 5, at most 1), spread over the card's time.
 */
export function paceLayer(b: BeatBoardData, size: number, times: ScriptTimes): HeatCell[] {
  const idx = paceIndex(b, times);
  const off = b.beats
    .map((x) => ({ x, p: beatPace(b, x, times, idx) }))
    .filter((o) => o.p && (o.p.lengthOff || o.p.posOff))
    .map(({ x, p }) => ({
      x,
      m: Math.max(p!.lengthOff ? Math.min(1, Math.abs(p!.lengthDiff) / Math.max(x.length, 1)) : 0, p!.posOff ? Math.min(1, Math.abs(p!.planPos - p!.realPos) * 5) : 0),
    }));
  return finish(
    windows(b, size).map((w) => {
      let value = 0;
      const names: string[] = [];
      for (const { x, m } of off) {
        const hit = x.length > 0 ? overlap(x.start, x.start + x.length, w.start, w.end) > 1e-9 : x.start >= w.start && x.start < w.end;
        if (!hit) continue;
        value += m;
        names.push(x.title || 'Bez názvu');
      }
      return { ...w, value, text: names.length ? `mimo tempo: ${names.join(', ')}` : 'v tempu' };
    }),
  );
}

/**
 * One sentence for screen readers: the strongest stretch and up to three empty stretches (a run of
 * windows without a value).
 */
export function summary(cells: readonly HeatCell[], what: string): string {
  if (!cells.length) return `${what}: časová osa je prázdná.`;
  const max = cells.reduce((a, c) => (c.value > a.value ? c : a), cells[0]);
  if (max.value <= 0) return `${what}: nikde nic.`;
  const empty: string[] = [];
  let run: HeatCell[] = [];
  const flush = () => {
    if (run.length) empty.push(`${fmtMin(run[0].start)}–${fmtMin(run[run.length - 1].end)} min`);
    run = [];
  };
  for (const c of cells) {
    if (c.value <= 0) run.push(c);
    else flush();
  }
  flush();
  const most = `nejvíc ${fmtMin(max.start)}–${fmtMin(max.end)} min (${max.text})`;
  const gaps = empty.length ? `; prázdné úseky: ${empty.slice(0, 3).join(', ')}${empty.length > 3 ? ` a další (${empty.length - 3})` : ''}` : '; žádný prázdný úsek';
  return `${what}: ${most}${gaps}.`;
}
