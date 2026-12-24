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

/** What an alternate was put away from: the shared text (its id) and the hash of the words; '' = a lost switch's own. */
export interface PutFrom {
  o: string;
  h: string;
  /** The user had saved that version before: written over in another one, it is still an alternate of its own. */
  c?: boolean;
}

/** The alternates of the switches in these entries: the one put away (`p`) and the lost switch's own. */
export const idsPut = (list: readonly (readonly [key: string, p: string | undefined, o: string | undefined, h: string, c: boolean])[]): Map<string, PutFrom> =>
  new Map(list.flatMap(([key, p, o, h, c]): [string, PutFrom][] => [[restoredId(key), { o: '', h: '' }], ...(p ? [[p, { o: o ?? '', h, c }] as [string, PutFrom]] : [])]));

/** By their paragraph – of a document only read (without `watchParagraphs`). */
export function putAlts(doc: Y.Doc): Map<string, Map<string, PutFrom>> {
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
