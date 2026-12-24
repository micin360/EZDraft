/**
 * Team report: a Markdown summary of the Beat Board (act by act, with discussions) and all
 * ScriptNotes (with replies) and the open merge conflicts (#45), meant to be sent to collaborators or
 * pasted into a team chat / wiki.
 */
import { Comment, Project } from './types';
import { beatsByAct, fmtMin } from './story';
import type { SceneInfo } from './scenes';
import { formatDate, getAuthor } from './identity';
import { isLineChange, itemThere, placeLabel } from './conflicts';
import { shownVersion } from './conflictwords';
import { plainCiteText } from './textrefs';
import { clipText } from './shorttext';

/** „1 otevřená“, „2 otevřené“, „5 otevřených“ (a note; #485). */
export const openNotes = (n: number) => `${n} ${n === 1 ? 'otevřená' : n >= 2 && n <= 4 ? 'otevřené' : 'otevřených'}`;

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();

function thread(comments: Comment[], indent = '  '): string[] {
  return comments.map((c) => `${indent}- 💬 **${c.author || 'Anonym'}** (${formatDate(c.created)}): ${oneLine(c.text)}`);
}

export function teamReport(p: Project, scenes: SceneInfo[], blockOrder: Map<string, number>): string {
  const out: string[] = [];
  const title = p.meta.title.trim() || 'Scénář';
  out.push(`# ${title} – podklady pro tým`, '');
  out.push(`_Exportováno ${formatDate(new Date().toISOString())}${getAuthor() ? ` · ${getAuthor()}` : ''}${p.meta.draftDate ? ` · verze ${p.meta.draftDate}` : ''}_`, '');

  // ---- Beat Board: act by act, beats in story order, with their lane.
  const board = p.beatBoard;
  const lanes = new Map(board.lanes.map((l) => [l.id, l.name]));
  out.push('## Beat Board', '');
  if (!board.beats.length) out.push('_Beat Board je prázdný._', '');
  for (const { act, start, end, beats } of beatsByAct(board)) {
    if (!beats.length) continue;
    out.push(`### ${act.name || 'Akt'} _(${fmtMin(start)}–${fmtMin(end)} min)_`, '');
    for (const b of beats) {
      const scene = scenes.find((s) => s.id === b.sceneId);
      const sceneTxt = scene ? ` _(scéna ${scene.label}: ${scene.heading})_` : '';
      out.push(`- **${b.title || 'bez názvu'}** [${lanes.get(b.laneId) ?? ''}, ${fmtMin(b.start)} min]${sceneTxt}${b.text ? ` – ${oneLine(plainCiteText(p, b.text))}` : ''}${b.image ? ' 🖼' : ''}`);
      out.push(...thread(b.comments));
    }
    out.push('');
  }

  // ---- ScriptNotes in script order
  const tags = new Map(p.noteTags.map((t) => [t.id, t.name]));
  const sceneOf = (blockId: string) => {
    const i = blockOrder.get(blockId);
    if (i === undefined) return null;
    let found: SceneInfo | null = null;
    for (const s of scenes) if (s.start <= i) found = s;
    return found;
  };
  const notes = [...p.notes].sort((a, b) => (blockOrder.get(a.blockId) ?? 1e9) - (blockOrder.get(b.blockId) ?? 1e9) || a.start - b.start);
  const open = notes.filter((n) => !n.resolved).length;
  out.push(`## ScriptNotes (${openNotes(open)} z ${notes.length})`, '');
  if (!notes.length) out.push('_Žádné poznámky._', '');
  for (const n of notes) {
    const s = sceneOf(n.blockId);
    const where = s ? `Scéna ${s.label}` : blockOrder.has(n.blockId) ? 'Před první scénou' : 'Smazaný řádek';
    out.push(
      `- ${n.resolved ? '✅' : '🚩'} **[${tags.get(n.tag) ?? 'Poznámka'}]** ${where}: „${clipText(oneLine(n.quote), 160)}“`,
      `  ${oneLine(n.text) || '_(bez textu)_'} — ${n.author || 'Anonym'}, ${formatDate(n.created)}${n.draft ? `, ${n.draft}` : ''}`,
    );
    out.push(...thread(n.replies, '  '));
  }
  out.push('');
  // ---- Open merge conflicts (#45): where, the version kept and the other one – to agree on them as a
  // team. Left out when there are none; images only named (never their data).
  const conflicts = (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
  if (conflicts.length) {
    out.push(`## Otevřené konflikty sloučení (${conflicts.length})`, '');
    const version = (c: (typeof conflicts)[number], v: string | undefined) => {
      // An image never with its data (also a data: URL in a record of another kind).
      if (c.kind === 'image' || (v && /^data:/i.test(v.trim()))) return '_(obrázek)_';
      if (v === undefined) return '_(nezachováno)_';
      let t = shownVersion(p, c, v);
      if (c.kind === 'value' && t === v) {
        try {
          const x: unknown = JSON.parse(v);
          t = typeof x === 'string' ? x : JSON.stringify(x);
        } catch {
          // kept as it is
        }
      }
      const one = [...oneLine(t)]; // code points: an emoji is never cut in half
      return one.length ? `„${one.length > 300 ? one.slice(0, 300).join('') + '…' : one.join('')}“` : '_(prázdné)_';
    };
    for (const c of conflicts) {
      const by = [c.by ? oneLine(c.by) : '', c.at ? formatDate(c.at) : ''].filter(Boolean).join(', ');
      out.push(`- ⚠️ **${oneLine(placeLabel(p, c))}**${by ? ` _(${by})_` : ''}`);
      if (c.kind === 'copy' || c.kind === 'summary') continue;
      if (isLineChange(c)) {
        out.push(`  - Řádek byl mezitím smazán nebo spojen s jiným${c.place && itemThere(p, c.place) ? ', ve scénáři zase je' : ''}. Nepřenesená změna: ${version(c, c.other)}`);
        continue;
      }
      // An edit of an item a collaborator deleted (#571, D-199).
      if (c.kind === 'deleted') {
        out.push(`  - Položka byla mezitím smazána${c.place && itemThere(p, c.place) ? ', v projektu zase je' : ''}. Text úpravy: ${version(c, c.other)}`);
        continue;
      }
      out.push(`  - Ponecháno: ${version(c, c.kept)}`, `  - Druhá verze: ${version(c, c.other)}`);
    }
    out.push('');
  }
  return out.join('\n');
}
