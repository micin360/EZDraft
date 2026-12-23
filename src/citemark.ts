/**
 * The grammar of a citation mark in a text field (#286, D-194) – `[@hint|id]` / `[@hint|id, place]` – kept
 * apart from textrefs.ts so the text merge (mergetext.ts) can treat a mark as one piece without importing
 * the research logic.
 */
import { LOCATOR_MAX } from './types';

/** A hint is at most this long (code points); the place in the source as in the script (LOCATOR_MAX). */
export const CITE_HINT_MAX = 60;
/** What a source's id may look like in a mark (the app's ids: `uid()`). */
export const CITE_ID_SRC = '[A-Za-z0-9_-]{1,64}';
/** Hint: no bar, bracket or line break; the place: the same, after a comma. */
const CITE_SRC = `\\[@([^|\\[\\]\\r\\n]{0,${CITE_HINT_MAX}})\\|(${CITE_ID_SRC})(?:,\\s*([^|\\[\\]\\r\\n]{1,${LOCATOR_MAX}}))?\\]`;
/** A fresh global regex of a citation mark: group 1 the hint, 2 the source's id, 3 the place. */
export const citeTokenRe = (): RegExp => new RegExp(CITE_SRC, 'gu');
