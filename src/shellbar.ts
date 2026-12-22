/**
 * Small bars above the status bar for the app itself (D-184): an update being downloaded or ready, errors
 * since the last start. Apart from the project's notices (#notice): they never replace or wait for them.
 * The message is a polite live region (said when it changes); the progress and its figure are not, so a
 * download isn't read out at every percent.
 */

export interface BarAction {
  label: string;
  primary?: boolean;
  run(): void;
}

export interface BarSpec {
  text: string;
  /** 0–100, or null for a download of unknown size; undefined = no progress bar. */
  progress?: number | null;
  /** Shown next to the progress (e.g. „45 %“), not read out. */
  detail?: string;
  actions?: BarAction[];
  /** Closed by the user (the bar's ✕). */
  onClose?(): void;
}

interface Bar {
  el: HTMLElement;
  text: HTMLElement;
  progress: HTMLProgressElement;
  detail: HTMLElement;
  actions: HTMLElement;
  keys: string;
  /** The message to show (a new bar's is set a frame later – always the latest). */
  want: string;
  onClose?: () => void;
}

let host: HTMLElement | null = null;
const bars = new Map<string, Bar>();

function hostEl(): HTMLElement {
  if (host?.isConnected) return host;
  host = document.createElement('div');
  host.className = 'shell-bars';
  document.body.append(host);
  return host;
}

function make(id: string): Bar {
  const el = document.createElement('div');
  el.className = 'shell-bar';
  el.dataset.bar = id;
  const text = document.createElement('span');
  text.className = 'shell-bar-text';
  text.setAttribute('role', 'status');
  text.setAttribute('aria-live', 'polite');
  const progress = document.createElement('progress');
  progress.className = 'shell-bar-progress';
  progress.max = 100;
  progress.setAttribute('aria-label', 'Průběh stahování');
  const detail = document.createElement('span');
  detail.className = 'shell-bar-detail';
  detail.setAttribute('aria-hidden', 'true');
  const actions = document.createElement('span');
  actions.className = 'shell-bar-actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn shell-bar-close';
  close.textContent = '✕';
  close.title = 'Skrýt';
  close.setAttribute('aria-label', 'Skrýt');
  const bar: Bar = { el, text, progress, detail, actions, keys: '', want: '' };
  close.addEventListener('click', () => {
    hideBar(id);
    bar.onClose?.();
  });
  el.append(text, progress, detail, actions, close);
  hostEl().append(el);
  bars.set(id, bar);
  return bar;
}

/** Shows the bar `id`, or updates it in place (only what changed). */
export function showBar(id: string, spec: BarSpec): void {
  const fresh = !bars.has(id);
  const bar = bars.get(id) ?? make(id);
  bar.onClose = spec.onClose;
  // A new bar's message is set after the bar is in the page, so it is announced.
  bar.want = spec.text;
  if (fresh) requestAnimationFrame(() => (bar.text.textContent = bar.want));
  else if (bar.text.textContent !== spec.text && bar.text.textContent !== '') bar.text.textContent = spec.text;
  bar.progress.hidden = spec.progress === undefined;
  if (spec.progress === null) bar.progress.removeAttribute('value');
  else if (spec.progress !== undefined) bar.progress.value = spec.progress;
  bar.detail.textContent = spec.detail ?? '';
  bar.detail.hidden = !spec.detail;
  const acts = spec.actions ?? [];
  const keys = acts.map((a) => `${a.label}|${a.primary ? 1 : 0}`).join('\n');
  if (keys !== bar.keys) {
    bar.keys = keys;
    bar.actions.replaceChildren(
      ...acts.map((a) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = a.primary ? 'btn primary' : 'btn';
        b.textContent = a.label;
        return b;
      }),
    );
  }
  // The handlers of this update (the labels may be the same, the actions new).
  Array.from(bar.actions.children).forEach((b, i) => ((b as HTMLButtonElement).onclick = () => acts[i]?.run()));
}

export function hideBar(id: string): void {
  bars.get(id)?.el.remove();
  bars.delete(id);
}

export const barShown = (id: string): boolean => bars.has(id);

