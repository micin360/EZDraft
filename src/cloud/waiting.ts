/** What the app waits for (#597, D-208): an action that needs the server never looks like nothing happened. */
export const SAY_WAIT_MS = 2_000;

let box: HTMLElement | null = null;
/** The lines being said or about to be. */
const lines = new Set<() => void>();

/** The place for it, empty: only what comes into one already there is announced. */
export function prepareWaiting(): HTMLElement {
  if (!box) {
    box = document.createElement('div');
    box.className = 'cloud-wait';
    box.setAttribute('role', 'status');
    document.body.append(box);
  }
  return box;
}

/** Says `text` at the bottom of the window (over the Projects page too) after `afterMs`; the returned function takes it back. */
export function waiting(text: string, afterMs = SAY_WAIT_MS): () => void {
  const place = prepareWaiting();
  const line = document.createElement('p');
  line.textContent = text;
  const show = () => void place.append(line);
  const timer = afterMs ? window.setTimeout(show, afterMs) : 0;
  if (!afterMs) show();
  const done = () => {
    lines.delete(done);
    clearTimeout(timer);
    line.remove();
  };
  lines.add(done);
  return done;
}

/** Another account now (#616): what the previous one's actions wait for is nothing to it. */
export function dropWaiting() {
  for (const done of [...lines]) done();
}

/** The same inside a dialog (which covers the window): into `el`, unless it says something else already. */
export function waitingIn(el: HTMLElement, text: string): () => void {
  const timer = window.setTimeout(() => {
    if (!el.textContent) el.textContent = text;
  }, SAY_WAIT_MS);
  return () => {
    clearTimeout(timer);
    if (el.textContent === text) el.textContent = '';
  };
}
