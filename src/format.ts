/**
 * The format number of the project (D-185): the one level of this app. Every project it saves (a file, Drive,
 * a copy, a backup, a merge of files, the shared document) carries it as its write level (`rev.rw`, `f/rw`),
 * so an app with a lower number opens it read-only instead of dropping what it doesn't know when saving.
 *
 * Raised by one ONLY by the merge gate, once per merged batch that changes the format (a new field, section
 * or type in the project or in the shared document); never lowered. Features never change it themselves.
 */
export const FORMAT_LEVEL = 33;
