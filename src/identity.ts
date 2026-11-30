/** The writer's name, used to sign ScriptNotes and comments so a team can tell who said what. */
const KEY = 'aidraft.author';

export function getAuthor(): string {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

/** A name as it goes on records (conflicts, K5): trimmed, at most 100 characters; none -> undefined. */
export function nameTag(name: string): string | undefined {
  const t = Array.from(name.trim()).slice(0, 100).join('').trim();
  return t || undefined;
}

/** The author's name for records (self-stated, not an audit trail). */
export function authorTag(): string | undefined {
  return nameTag(getAuthor());
}

export function setAuthor(name: string) {
  try {
    localStorage.setItem(KEY, name.trim());
  } catch {
    /* storage unavailable */
  }
}

export const nowIso = () => new Date().toISOString();

export function formatDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('cs-CZ');
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
