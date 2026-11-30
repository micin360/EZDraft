/** The writer's name, used to sign ScriptNotes and comments so a team can tell who said what. */
import { getSetting, setSetting } from './settings';

/** Stored as before (`aidraft.author`, a trimmed string) – through the device preferences (D-067). */
export function getAuthor(): string {
  return getSetting('author');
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

/** false = not stored on this device (applies until the app closes). */
export function setAuthor(name: string): boolean {
  return setSetting('author', name.trim());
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
