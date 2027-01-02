/**
 * A big project's text worked on in short steps (#825, D-271): what goes through all of it (its hash, its bytes) would
 * stop the window for a moment – while the user writes. A usual project is done at once, as before.
 */
import { Hash53, valueHash } from './conflicts';

/** From this many characters on. */
export const BIG_TEXT = 1_000_000;
/** Characters done in one step. */
const STEP = 1_000_000;

/** The window gets its turn (keys, painting). None in a hidden one: nobody writes there, and its timers wait whole seconds. */
export const breath = (): Promise<void> => (typeof document !== 'undefined' && document.hidden ? Promise.resolve() : new Promise((r) => setTimeout(r, 0)));
/** … before the next piece of work with a big text. */
export const breathOver = (text: string): Promise<void> => (text.length > BIG_TEXT ? breath() : Promise.resolve());

/**
 * The text in pieces that can be worked on one by one: each next one begins with a printable ASCII character – never the
 * second half of a pair, nor anything that joins the character before it (NFC).
 */
export function pieces(text: string, step = STEP): string[] {
  const out: string[] = [];
  for (let from = 0; from < text.length; ) {
    let to = Math.min(text.length, from + step);
    while (to < text.length && (text.charCodeAt(to) < 0x20 || text.charCodeAt(to) > 0x7e)) to++;
    out.push(text.slice(from, to));
    from = to;
  }
  return out;
}

/** The hashes of the last contents: the same few are asked for again and again (#117). */
const hashes = new Map<string, string>();
const HASHES_MAX = 8;
function keep(content: string, h: string): string {
  if (hashes.size >= HASHES_MAX) hashes.delete(hashes.keys().next().value!);
  hashes.set(content, h);
  return h;
}

/** `valueHash` of a whole project's content, remembered. */
export const contentHash = (content: string): string => hashes.get(content) ?? keep(content, valueHash(content));

/** Works the hash of a big content out in steps: `contentHash` has it at once then. */
export async function hashAhead(content: string): Promise<void> {
  if (content.length <= BIG_TEXT || hashes.has(content)) return;
  const h = new Hash53();
  for (const p of pieces(content)) {
    await breath();
    h.add(p.normalize('NFC'));
  }
  if (!hashes.has(content)) keep(content, h.value().toString(36));
}

/** The bytes made last – a delivery asks for the same ones several times – and for how long they are kept. */
let made: { text: string; bytes: Uint8Array<ArrayBuffer> } | null = null;
let forget: ReturnType<typeof setTimeout> | undefined;
const KEEP_MS = 10_000;

/** The text in UTF-8, a big one made in steps. Never written into by who gets it. */
export async function utf8Of(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const enc = new TextEncoder();
  if (text.length <= BIG_TEXT) return enc.encode(text) as Uint8Array<ArrayBuffer>;
  if (made?.text !== text) {
    const parts: Uint8Array[] = [];
    for (const p of pieces(text)) {
      await breath();
      parts.push(enc.encode(p));
    }
    await breath();
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.length;
    }
    made = { text, bytes };
  }
  clearTimeout(forget);
  forget = setTimeout(() => (made = null), KEEP_MS);
  (forget as unknown as { unref?: () => void }).unref?.();
  return made!.bytes;
}
