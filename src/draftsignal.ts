/** A text written and not sent changed, by typing or by the app (sent, given up): told by its view, kept by unsent.ts (#827). */
let told: () => void = () => undefined;
export const onDraftChanged = (fn: () => void) => void (told = fn);
export const draftChanged = () => told();
