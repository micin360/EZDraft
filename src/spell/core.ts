/**
 * The spelling checker (#303): spellbook.wasm (spell-wasm/, helix-editor/spellbook) with a Hunspell
 * dictionary. Runs in the spelling worker (worker.ts), and in Node in the tests. The module imports
 * nothing – it gets only the bytes it is given.
 */

interface Exports {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  init(aff: number, affLen: number, dic: number, dicLen: number): number;
  check(p: number, n: number): number;
  suggest(p: number, n: number): number;
  out_ptr(): number;
}

/** Suggestions offered for a word (the checker may find more). */
export const MAX_SUGGESTIONS = 8;

export class SpellCore {
  private enc = new TextEncoder();
  private dec = new TextDecoder();

  private constructor(private x: Exports) {}

  /** Compiles the module and loads the dictionary; throws when either cannot be used. */
  static async create(wasm: BufferSource, aff: string, dic: string): Promise<SpellCore> {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    const core = new SpellCore(instance.exports as unknown as Exports);
    if (!core.call(aff, (a, an) => core.call(dic, (d, dn) => core.x.init(a, an, d, dn)))) throw new Error('Slovník se nepodařilo načíst.');
    return core;
  }

  /** Runs `f` with the text copied into the module's memory, then frees it. */
  private call<T>(text: string, f: (p: number, n: number) => T): T {
    const bytes = this.enc.encode(text);
    const p = this.x.alloc(bytes.length);
    try {
      new Uint8Array(this.x.memory.buffer, p, bytes.length).set(bytes);
      return f(p, bytes.length);
    } finally {
      this.x.dealloc(p, bytes.length);
    }
  }

  check(word: string): boolean {
    return this.call(word, (p, n) => this.x.check(p, n)) === 1;
  }

  suggest(word: string): string[] {
    const len = this.call(word, (p, n) => this.x.suggest(p, n));
    if (!len) return [];
    const text = this.dec.decode(new Uint8Array(this.x.memory.buffer, this.x.out_ptr(), len));
    return text.split('\n').filter(Boolean).slice(0, MAX_SUGGESTIONS);
  }
}
