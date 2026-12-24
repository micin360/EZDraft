import { DELETED_EDIT_MSG, keepDeletedEdit } from './conflicts';
import { stripInvisible } from './shorttext';
import type { Project } from './types';

/**
 * A text written into an item a collaborator deleted meanwhile (#571, #572, D-199): the views tell it here when the
 * field is left (or saved). `was` = the item as the view last showed it. Nothing happens when the item is there.
 */
export type LostEdit = (col: string, was: { id: string }, field: string, text: string) => void;

export interface GoneHost {
  project(): Project;
  /** The project changed: saved, sent. */
  change(): void;
  readOnly(): boolean;
  say(text: string): void;
}

/** The text goes into „Konflikty sloučení“ and it is said; the item stays deleted. False = nothing to keep. */
export function keepGone(host: GoneHost, ...[col, was, field, text]: Parameters<LostEdit>): boolean {
  if (host.readOnly() || !keepDeletedEdit(host.project(), { col, item: was.id, field }, was, stripInvisible(text))) return false;
  host.change();
  host.say(DELETED_EDIT_MSG);
  return true;
}
