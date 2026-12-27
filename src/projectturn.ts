/**
 * Is the project a dialog was opened for still the open one? (#767) Loaded again – a newer version of it – it is
 * another object but the same project: what was asked goes on in the version shown now, read again after the answer.
 */
let turn = 0;

/** Another project is shown from now on (`loadProject`; never when the same one is only loaded again). */
export function anotherProject(): void {
  turn++;
}

/** Remembers the open project; the answer says whether it is still the one shown. */
export function sameProjectStill(): () => boolean {
  const was = turn;
  return () => turn === was;
}
