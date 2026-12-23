/**
 * The text of a text file read as bytes (#301, #509): one recognition for every way a screenplay comes in –
 * Importovat scénář…, Soubor › Otevřít…, recent files, a version from a file. Pure, without imports.
 */

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

/** Text of a text file: UTF-8 (BOM or not), UTF-16 with a BOM, else Windows-1250 (older Czech files). */
export function decodeText(b: Uint8Array): string {
  if (startsWith(b, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (startsWith(b, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(b.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('windows-1250').decode(b);
    } catch {
      return new TextDecoder('utf-8').decode(b);
    }
  }
}
