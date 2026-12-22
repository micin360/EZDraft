/**
 * A minimal ZIP reader for imported documents (.docx, #301). The file is untrusted input: only the
 * entries asked for are read, each through the platform's own inflate (`DecompressionStream`, no
 * library) with a hard cap on its unpacked size that is enforced while inflating – never trusting the
 * sizes the archive declares (zip bomb). Encrypted entries, ZIP64 and methods other than stored and
 * deflate are refused. Nothing is executed or written anywhere.
 */

export class ZipError extends Error {}

/** Limits of an archive. */
export const ZIP_LIMITS = { entries: 10_000, nameBytes: 1024 };

interface Entry {
  method: number;
  flags: number;
  compSize: number;
  size: number;
  offset: number;
}

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

/** The archive's directory: entry name → where and how it is stored. */
function directory(b: Uint8Array): Map<string, Entry> {
  // End of central directory: the last 22 bytes plus a comment of at most 64 kB.
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (u32(b, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('Soubor není dokument Wordu (chybí obsah archivu ZIP).');
  const count = u16(b, eocd + 10);
  const cdSize = u32(b, eocd + 12);
  const cdOffset = u32(b, eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('Dokument je ve formátu ZIP64, který import nepodporuje.');
  if (count > ZIP_LIMITS.entries) throw new ZipError('Dokument obsahuje příliš mnoho souborů.');
  if (cdOffset + cdSize > b.length) throw new ZipError('Dokument je poškozený (useknutý archiv).');
  const map = new Map<string, Entry>();
  const dec = new TextDecoder('utf-8');
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) throw new ZipError('Dokument je poškozený (neplatný adresář archivu).');
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    if (nameLen > ZIP_LIMITS.nameBytes || p + 46 + nameLen > b.length) throw new ZipError('Dokument je poškozený (neplatný název v archivu).');
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    // The first entry of a name wins (a second one could hide behind it in another reader).
    if (!map.has(name)) {
      map.set(name, { flags: u16(b, p + 8), method: u16(b, p + 10), compSize: u32(b, p + 20), size: u32(b, p + 24), offset: u32(b, p + 42) });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return map;
}

/** Compressed bytes written at once (deflate inflates ~1032× at most: ≤ ~16 MB per piece). */
const INFLATE_CHUNK = 16 * 1024;

/**
 * Resolves on the next task (a message to itself, no timer clamp): pending promise reactions – the reader's – run first.
 * Falls back to a zero timer where MessageChannel is missing.
 */
function nextTask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((r) => setTimeout(r, 0));
  return new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      ch.port2.close();
      r();
    };
    ch.port2.postMessage(null);
  });
}

/** Inflates raw deflate data, stopping as soon as more than `max` bytes come out. */
async function inflate(data: Uint8Array, max: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('Tento systém neumí rozbalit dokument (chybí DecompressionStream) – aktualizujte ho.');
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  // Fed in small pieces while the output is read: a stream inflates a whole written chunk before anything can be
  // read, so one big write would inflate a zip bomb completely (G4). A piece of 16 kB inflates to ~16 MB at most.
  // The next piece waits until the reader has taken (and checked against the cap) the output of the last one: after
  // the write settles, whole task turns go by until one passes in which the reader got nothing more. Without this
  // wait the feeding raced the reader – how much of a bomb was inflated depended on the machine (#384). An inflater
  // as the Compression Streams spec has it (the browsers) has queued a piece's output when its write settles, so
  // exactly the pieces up to the one that passes the cap are fed; Node's adapter settles a write before its zlib
  // thread is done, so there the wait only narrows the race (its own buffer, 64 kB, bounds it).
  let stopped = false;
  let reads = 0;
  void (async () => {
    for (let i = 0; i < data.byteLength && !stopped; i += INFLATE_CHUNK) {
      await writer.write(data.subarray(i, i + INFLATE_CHUNK) as unknown as BufferSource);
      for (let seen = -1; !stopped && seen !== reads; ) {
        seen = reads;
        await nextTask();
      }
    }
    if (!stopped) await writer.close();
  })().catch((e: unknown) => {
    // A feeding that fails for another reason than the stream's own error errors the stream: the reader ends with
    // "damaged" instead of waiting for ever.
    if (!stopped) void writer.abort(e).catch(() => undefined);
  });
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      reads++;
      total += value.byteLength;
      if (total > max) throw new ZipError('Dokument je po rozbalení příliš velký – z bezpečnostních důvodů se neotevře.');
      parts.push(value);
    }
  } catch (e) {
    stopped = true;
    void reader.cancel().catch(() => undefined);
    void writer.abort().catch(() => undefined);
    if (e instanceof ZipError) throw e;
    throw new ZipError('Dokument je poškozený (data nejde rozbalit).');
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export interface ZipReader {
  has(name: string): boolean;
  /** The entry as UTF-8 text, at most `max` bytes unpacked; null when the archive has no such entry. */
  text(name: string, max: number): Promise<string | null>;
}

/** Opens an archive held in memory. Throws ZipError for anything that is not a plain ZIP. */
export function openZip(b: Uint8Array): ZipReader {
  const dir = directory(b);
  return {
    has: (name) => dir.has(name),
    async text(name, max) {
      const e = dir.get(name);
      if (!e) return null;
      if (e.flags & 1) throw new ZipError('Dokument je zašifrovaný (chráněný heslem) – nejde importovat.');
      if (e.size > max) throw new ZipError('Dokument je po rozbalení příliš velký – z bezpečnostních důvodů se neotevře.');
      const p = e.offset;
      if (p + 30 > b.length || u32(b, p) !== 0x04034b50) throw new ZipError('Dokument je poškozený (neplatná položka archivu).');
      const start = p + 30 + u16(b, p + 26) + u16(b, p + 28);
      const end = start + e.compSize;
      if (end > b.length) throw new ZipError('Dokument je poškozený (useknutá položka archivu).');
      const data = b.subarray(start, end);
      let raw: Uint8Array;
      if (e.method === 0) {
        if (data.byteLength > max) throw new ZipError('Dokument je po rozbalení příliš velký – z bezpečnostních důvodů se neotevře.');
        raw = data;
      } else if (e.method === 8) raw = await inflate(data, max);
      else throw new ZipError('Dokument používá nepodporovanou kompresi.');
      return new TextDecoder('utf-8').decode(raw);
    },
  };
}
