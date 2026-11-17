/**
 * Three-way merge of two versions of a project that diverged from a common base
 * (the same project saved on two devices, a file changed by another program …).
 *
 * Both versions are replayed as edits on top of the base in two CRDT replicas and the replicas
 * are merged: text edits in different places of the same line both survive, structural changes
 * (new / deleted / moved elements) combine, board / notes items merge per item (only when both
 * sides changed the very same item, one of the two versions is kept – deterministically on every
 * device). Nothing is silently thrown away the way whole-document last-writer-wins would.
 */
import * as Y from 'yjs';
import type { Project } from '../types';
import { projectEntries, stableStringify, SyncEngine } from '../cloud/engine';

export function merge3(base: Project, local: Project, remote: Project): Project {
  const a = new SyncEngine();
  a.seed(base);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  b.read(base);

  a.pushBlocks(local.blocks);
  a.pushData(local);
  b.pushBlocks(remote.blocks);
  b.pushData(remote);

  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  // Per-user things that are not part of the shared document (board view …) come from local.
  const merged = a.read(local);
  a.doc.destroy();
  b.doc.destroy();
  merged.rev = {
    updatedAt: Date.now(),
    version: Math.max(local.rev?.version ?? 0, remote.rev?.version ?? 0) + 1,
  };
  return merged;
}

/** Content equality of two projects (ignores the revision stamp). */
export function sameContent(a: Project, b: Project): boolean {
  const strip = (p: Project) => stableStringify({ ...p, rev: undefined, beatBoard: { ...p.beatBoard, view: undefined } });
  return strip(a) === strip(b);
}

/** Same shared content (script + board + notes + settings) – what the live session synchronises. */
export function sameShared(a: Project, b: Project): boolean {
  const blocks = (p: Project) => stableStringify(p.blocks.map((x) => [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '']));
  if (blocks(a) !== blocks(b)) return false;
  const ea = projectEntries(a);
  const eb = projectEntries(b);
  if (ea.size !== eb.size) return false;
  for (const [k, v] of ea) if (eb.get(k) !== v) return false;
  return true;
}

/** Next revision stamp for a save. */
export function bumpRev(p: Project): Project {
  p.rev = { updatedAt: Date.now(), version: (p.rev?.version ?? 0) + 1 };
  return p;
}
