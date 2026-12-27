/**
 * „Smazat scénu“ from the Nástěnka and the panel of scenes (#575): the scene is known by its id, and the script
 * is read again after the question – a collaborator may write into it, add scenes before it or delete it while
 * the question is open. Kept out of main.ts so that it can be tested.
 */
import { askDelete, goesOn, OTHER_PROJECT } from './askdelete';
import { sameProjectStill } from './projectturn';
import { deleteScene, getScenes } from './scenes';
import { iso } from './shorttext';
import { deleteSceneNote } from './stash';
import type { TextMark } from './textmarks';
import type { Block, Project } from './types';

export const SCENE_GONE = 'Scéna už ve scénáři není – nic se nezměnilo.';

export interface RemoveSceneHost {
  project(): Project;
  /** The script as the editor has it now. */
  blocks(): Block[];
  /** The script's formatting and footnotes now (a footnote's text is writing too). */
  marks(): readonly TextMark[];
  readOnly(): boolean;
  replace(blocks: Block[]): void;
  say(text: string): void;
}

/** What of a paragraph is the user's work (its colour, bold and the like don't count as writing). */
const written = (b: Block) => [b.id, b.type, b.text, b.synopsis ?? '', b.img?.src ?? ''];

/** Asks and deletes the scene; true = deleted. */
export async function removeScene(host: RemoveSceneHost, id: string): Promise<boolean> {
  const still = sameProjectStill();
  const find = () => {
    if (!still()) return null; // another project opened while asking
    const blocks = host.blocks();
    const s = getScenes(blocks, host.project().sceneLock).find((x) => x.id === id);
    return s ? { s, blocks } : null;
  };
  const answer = await askDelete({
    now: () => {
      const f = find();
      if (!f) return null;
      const list = f.blocks.slice(f.s.start, f.s.end);
      const ids = new Set(list.map((b) => b.id));
      return [list.map(written), host.marks().flatMap((m) => (m.note && ids.has(m.blockId) ? [[m.note.id, m.note.text]] : []))];
    },
    text: () => {
      const { s, blocks } = find()!;
      return `Smazat scénu ${iso(s.label)}: ${iso(s.heading)}?\n\n${deleteSceneNote({ stash: host.project().stash, blocks }, id)} Vrátit to jde přes Zpět (Ctrl+Z).`;
    },
    readOnly: () => host.readOnly(),
  });
  if (!goesOn(answer, (t) => host.say(t), still() ? SCENE_GONE : OTHER_PROJECT)) return false;
  const f = find();
  if (!f) return false;
  host.replace(deleteScene(f.blocks, f.s.index));
  return true;
}
