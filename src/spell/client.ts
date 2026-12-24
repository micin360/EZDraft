/**
 * The app's side of the spelling worker (#303): starts it on the first request (never at start-up), keeps
 * the verdict of every word asked about (a word is sent once per language) and answers suggestions.
 */
import { netErrText } from '../neterror';
import type { SpellRequest, SpellResponse } from './protocol';

/** The checker: off (nothing asked yet), loading the dictionary, ready, or failed (fall back to the system). */
export type SpellState = 'idle' | 'loading' | 'ready' | 'failed';

/** The part of a Worker the client uses (a fake one in the tests). */
export interface WorkerLike {
  postMessage(m: SpellRequest): void;
  addEventListener(type: 'message', f: (e: MessageEvent<SpellResponse>) => void): void;
  addEventListener(type: 'error', f: (e: Event) => void): void;
  terminate(): void;
}

export interface SpellFiles {
  wasm: string;
  aff: string;
  dic: string;
}

/** Words sent in one request (the worker answers between batches, so a suggestion never waits long). */
export const BATCH = 400;

export class SpellClient {
  state: SpellState = 'idle';
  /** Time the worker took to load the checker and the dictionary (ms), once ready. */
  loadMs = 0;
  error = '';
  private worker: WorkerLike | null = null;
  private verdicts = new Map<string, boolean>();
  private inFlight = new Set<string>();
  private next = 1;
  private waiting = new Map<number, (r: SpellResponse) => void>();
  private suggestions = new Map<string, Promise<string[]>>();

  constructor(
    private files: SpellFiles,
    private spawn: () => WorkerLike,
    /** The state changed (loading → ready / failed). */
    private onState: () => void = () => undefined,
  ) {}

  /** Words are being checked now (their verdicts are still to come). */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  /** The verdict of a word (checker form): true = correct, false = misspelled, undefined = not known yet. */
  verdict(word: string): boolean | undefined {
    return this.verdicts.get(word);
  }

  private start(): WorkerLike | null {
    if (this.state === 'failed') return null;
    if (this.worker) return this.worker;
    try {
      this.worker = this.spawn();
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e));
      return null;
    }
    this.state = 'loading';
    this.worker.addEventListener('message', (e: MessageEvent<SpellResponse>) => this.receive(e.data));
    this.worker.addEventListener('error', () => this.fail('Kontrolu pravopisu se nepodařilo spustit.'));
    this.worker.postMessage({ type: 'init', ...this.files });
    this.onState();
    return this.worker;
  }

  private fail(message: string) {
    this.state = 'failed';
    this.error = netErrText(message) ?? message;
    this.worker?.terminate();
    this.worker = null;
    for (const f of this.waiting.values()) f({ type: 'failed', message });
    this.waiting.clear();
    this.inFlight.clear();
    this.onState();
  }

  private receive(r: SpellResponse) {
    if (r.type === 'ready') {
      this.state = 'ready';
      this.loadMs = r.ms;
      this.onState();
      return;
    }
    if (r.type === 'failed') return this.fail(r.message);
    const f = this.waiting.get(r.id);
    this.waiting.delete(r.id);
    f?.(r);
  }

  private ask(m: { type: 'check'; words: string[] } | { type: 'suggest'; word: string }): Promise<SpellResponse> {
    const w = this.start();
    if (!w) return Promise.resolve({ type: 'failed', message: this.error });
    const id = this.next++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      w.postMessage({ ...m, id } as SpellRequest);
    });
  }

  /** Starts the worker (loads the dictionary) without asking anything yet. */
  warm() {
    this.start();
  }

  /** Asks about the words not known yet; resolves when their verdicts are in (true = something new). */
  async check(words: Iterable<string>): Promise<boolean> {
    const todo = [...new Set(words)].filter((w) => !this.verdicts.has(w) && !this.inFlight.has(w));
    if (!todo.length) return false;
    for (const w of todo) this.inFlight.add(w);
    const batches: Promise<void>[] = [];
    for (let i = 0; i < todo.length; i += BATCH) {
      const part = todo.slice(i, i + BATCH);
      batches.push(
        this.ask({ type: 'check', words: part }).then((r) => {
          for (const w of part) this.inFlight.delete(w);
          if (r.type !== 'checked') return;
          const wrong = new Set(r.wrong);
          for (const w of part) this.verdicts.set(w, !wrong.has(w));
        }),
      );
    }
    await Promise.all(batches);
    return this.state === 'ready';
  }

  /** Suggestions for a misspelled word (empty when there are none or the checker failed). */
  suggest(word: string): Promise<string[]> {
    let s = this.suggestions.get(word);
    if (!s) {
      s = this.ask({ type: 'suggest', word }).then((r) => (r.type === 'suggested' ? r.words : []));
      this.suggestions.set(word, s);
      if (this.suggestions.size > 200) this.suggestions.delete(this.suggestions.keys().next().value!);
    }
    return s;
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    for (const f of this.waiting.values()) f({ type: 'failed', message: 'zrušeno' });
    this.waiting.clear();
  }
}
