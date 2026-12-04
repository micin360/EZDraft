/**
 * Network folders used by the Hub (a device preference, like recent files). The folder itself is
 * picked with the system dialog in a desktop build; only its path is kept here so the Network tab
 * can list projects saved there.
 */
const NETWORK_KEY = 'aidraft.networkDirs';

export function networkDirs(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(NETWORK_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string' && d.length > 0) : [];
  } catch {
    return [];
  }
}

/** Remembers a folder a network project was created in (the Hub lists all of them). */
export function rememberNetworkDir(dir: string) {
  try {
    const list = [dir, ...networkDirs().filter((d) => d !== dir)].slice(0, 8);
    localStorage.setItem(NETWORK_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}
