/**
 * Team report: a Markdown summary of the Beat Board (act by act, with discussions) and all
 * ScriptNotes (with replies), meant to be sent to collaborators or pasted into a team chat / wiki.
 */
import { Comment, Project } from './types';
import { beatsByAct, fmtMin } from './story';
import type { SceneInfo } from './scenes';
import { formatDate, getAuthor } from './identity';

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
      out.push(`- **${b.title || 'bez názvu'}** [${lanes.get(b.laneId) ?? ''}, ${fmtMin(b.start)} min]${sceneTxt}${b.text ? ` – ${oneLine(b.text)}` : ''}${b.image ? ' 🖼' : ''}`);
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
  out.push(`## ScriptNotes (${open} otevřených z ${notes.length})`, '');
  if (!notes.length) out.push('_Žádné poznámky._', '');
  for (const n of notes) {
    const s = sceneOf(n.blockId);
    const where = s ? `Scéna ${s.label}` : blockOrder.has(n.blockId) ? 'Před první scénou' : 'Smazaný řádek';
    out.push(
      `- ${n.resolved ? '✅' : '🚩'} **[${tags.get(n.tag) ?? 'Poznámka'}]** ${where}: „${oneLine(n.quote).slice(0, 160)}“`,
      `  ${oneLine(n.text) || '_(bez textu)_'} — ${n.author || 'Anonym'}, ${formatDate(n.created)}${n.draft ? `, ${n.draft}` : ''}`,
    );
    out.push(...thread(n.replies, '  '));
  }
  out.push('');
  return out.join('\n');
}
