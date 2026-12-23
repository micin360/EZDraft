/**
 * Secrets of the user (#285, D-193): the Zotero key now, the machine-translation key (#360) later – one store
 * for both. The page can only put a secret in, take it out and ask whether there is one; it can never read
 * it back:
 * - desktop: the system keychain (Windows Credential Manager) through three commands of the app
 *   (`secret_set`, `secret_delete`, `secret_has`); the value is used inside the app's own code only (a
 *   command of the feature, e.g. `zotero_get`, with its one fixed address) and never comes back to the page;
 * - web: in this page's memory only, until it is closed – never localStorage, the project, Firestore, a log
 *   or an error report; only the feature's own request gets it (`withWebSecret`).
 * Never shared with collaborators (it is not part of any project).
 */
import { isTauri } from './fileio';

export type SecretName = 'zotero' | 'translate';
export const SECRET_NAMES: readonly SecretName[] = ['zotero', 'translate'];

export type SecretErrorCode = 'invalid' | 'unavailable' | 'unsupported' | 'missing';

/** An error without the secret's value in it (its message is fixed text). */
export class SecretError extends Error {
  constructor(readonly code: SecretErrorCode) {
    super(
      code === 'invalid'
        ? 'Klíč nemá správný tvar.'
        : code === 'missing'
          ? 'Klíč není uložený.'
          : code === 'unsupported'
            ? 'Na tomto zařízení nelze klíč uložit do systémové klíčenky.'
            : 'Systémová klíčenka teď není dostupná.',
    );
    this.name = 'SecretError';
  }
}

/** The shape of each secret (the app's commands check the same). */
export function validSecret(name: SecretName, value: string): boolean {
  if (name === 'zotero') return /^[A-Za-z0-9]{24}$/.test(value);
  return /^[\x21-\x7e]{8,200}$/.test(value);
}

export interface SecretStore {
  /** Kept after the app closes (desktop keychain) – the web store forgets with the page. */
  readonly persistent: boolean;
  has(name: SecretName): Promise<boolean>;
  set(name: SecretName, value: string): Promise<void>;
  remove(name: SecretName): Promise<void>;
}

// ------------------------------------------------------------------ web: this page's memory

const memory = new Map<SecretName, string>();

const webStore: SecretStore = {
  persistent: false,
  has: (name) => Promise.resolve(memory.has(name)),
  set(name, value) {
    if (!validSecret(name, value)) return Promise.reject(new SecretError('invalid'));
    memory.set(name, value);
    return Promise.resolve();
  },
  remove(name) {
    memory.delete(name);
    return Promise.resolve();
  },
};

/**
 * Web only: gives the secret to `use` (the feature's own request to its fixed address) – never as a return
 * value of this module. Rejects with SecretError('missing') when there is none.
 */
export async function withWebSecret<T>(name: SecretName, use: (value: string) => Promise<T>): Promise<T> {
  const v = memory.get(name);
  if (v === undefined) throw new SecretError('missing');
  return use(v);
}

// ------------------------------------------------------------------ desktop: the system keychain

const CODES: readonly SecretErrorCode[] = ['invalid', 'unavailable', 'unsupported', 'missing'];
/** The command's error as a SecretError (an unknown one = unavailable; its text is never shown). */
const asSecretError = (e: unknown): SecretError => new SecretError(CODES.includes(e as SecretErrorCode) ? (e as SecretErrorCode) : 'unavailable');

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  try {
    return await core.invoke<T>(cmd, args);
  } catch (e) {
    throw asSecretError(e);
  }
}

const keychainStore: SecretStore = {
  persistent: true,
  has: async (name) => (await invoke<boolean>('secret_has', { name })) === true,
  async set(name, value) {
    if (!validSecret(name, value)) throw new SecretError('invalid');
    await invoke('secret_set', { name, value });
  },
  async remove(name) {
    await invoke('secret_delete', { name });
  },
};

/** The store of this platform. */
export function secretStore(): SecretStore {
  return isTauri() ? keychainStore : webStore;
}
