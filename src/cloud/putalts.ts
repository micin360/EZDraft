/**
 * Which alternates of a paragraph a switch put away or gave back (#619, D-219), by the entries of the document's map
 * `pd` (`paragraphs.ts`): only those are ever left out when the same version is there twice.
 */
import type * as Y from 'yjs';
import { conflictId } from '../conflicts';

/** The document's map of what the deletions of paragraphs knew. */
export const GONE_PARAS = 'pd';

/** The alternate a lost switch becomes again: the same one on every device. */
export const restoredId = (key: string) => conflictId(['alternate', key]).replace(/^mc/, 'av');

/** The alternate the text a switch met where its paragraph was moved to becomes, when the one it was put away as is not there (#619). */
export const metId = (key: string) => restoredId(`${key}|t`);

/** What an alternate was put away from: the shared text (its id) and the hash of the words (none: a lost switch's own). */
export interface PutFrom {
  o: string;
  h: string;
  /** The user had saved that version before: written over in another one, it is still an alternate of its own. */
  c?: boolean;
}

/** The alternates of the switches in these entries: the one put away (`p`; more than once when its words went on with a paragraph moved) and the lost switch's own. */
export const idsPut = (list: readonly (readonly [key: string, p: string | undefined, o: string | undefined, h: string, c: boolean])[]): Map<string, PutFrom[]> => {
  const out = new Map<string, PutFrom[]>();
  for (const [key, p, o, h, c] of list) {
    for (const own of [restoredId(key), metId(key)]) if (!out.has(own)) out.set(own, []);
    if (p) out.set(p, [...(out.get(p) ?? []), { o: o ?? '', h, c }]);
  }
  return out;
};

/** By their paragraph – of a document only read (without `watchParagraphs`). */
export function putAlts(doc: Y.Doc): Map<string, Map<string, PutFrom[]>> {
  const by = new Map<string, [string, string | undefined, string | undefined, string, boolean][]>();
  for (const [key, raw] of doc.getMap(GONE_PARAS).entries()) {
    if (!/^\d{1,16}:\d{1,16}\|/.test(key) || typeof raw !== 'string' || !raw.includes('"s":')) continue;
    try {
      const e = JSON.parse(raw) as { i?: unknown; o?: unknown; h?: unknown; s?: { p?: unknown; c?: unknown } } | null;
      if (typeof e?.i !== 'string' || !e.s || typeof e.s !== 'object') continue;
      by.set(e.i, [...(by.get(e.i) ?? []), [key, typeof e.s.p === 'string' ? e.s.p : undefined, typeof e.o === 'string' ? e.o : undefined, typeof e.h === 'string' ? e.h : '', e.s.c === 1]]);
    } catch {
      /* unreadable: none */
    }
  }
  return new Map([...by].map(([id, list]) => [id, idsPut(list)]));
}
