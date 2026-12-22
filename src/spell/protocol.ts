/** Messages between the app and the spelling worker (#303). */

export type SpellRequest =
  | { type: 'init'; wasm: string; aff: string; dic: string }
  | { type: 'check'; id: number; words: string[] }
  | { type: 'suggest'; id: number; word: string };

export type SpellResponse =
  | { type: 'ready'; ms: number }
  | { type: 'failed'; message: string }
  /** Of the words asked about, the misspelled ones (all others are correct). */
  | { type: 'checked'; id: number; wrong: string[] }
  | { type: 'suggested'; id: number; words: string[] };
