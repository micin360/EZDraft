/**
 * The update bar and the checks (D-184, issue #362) – desktop only. A check by itself 10 s after the start
 * and then at most once a day (when on); „Zkontrolovat aktualizace“ any time. The download is shown with
 * its progress; a downloaded update offers „Restartovat a nainstalovat“ and is otherwise installed when the
 * app closes. Every window shows the same state (the app's event).
 */
import { isTauri } from './fileio';
import { UPDATE_URL } from './notices';
import { APP_VERSION } from './releasenotes';
import { getSetting, setSetting } from './settings';
import { hideBar, showBar } from './shellbar';
import { checkDone, dueForCheck, FIRST_DELAY, megabytes, parseStatus, percent, statusText, TICK, UPDATE_EVENT, type UpdateStatus } from './updater';

const BAR = 'update';

/** The user asked (the bar tells the result); a check by itself is quiet unless there is something new. */
let asked = false;
/** „Skrýt“ during this download / this ready update: not shown again until the state moves on. */
let hiddenFor = '';
let last: UpdateStatus = { enabled: false, phase: 'idle' };
let fade: ReturnType<typeof setTimeout> | undefined;
/** The app's events so far: a check's answer older than an event is not shown over it. */
let events = 0;

async function invoke<T>(cmd: string): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd);
}

async function openReleases(): Promise<void> {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(UPDATE_URL);
  } catch {
    showBar(BAR, { text: `Stránku se nepodařilo otevřít: ${UPDATE_URL}`, again: true });
  }
}

async function restart(): Promise<void> {
  try {
    // Every window closes as when the app is closed (unsaved work is saved, or the window asks).
    await invoke('update_install');
  } catch (e) {
    showBar(BAR, { text: `Aktualizaci se nepodařilo spustit: ${String(e)}`, again: true });
  }
}

/** Shows the state (or hides the bar when there is nothing to say). */
export function render(st: UpdateStatus): void {
  last = st;
  const key = `${st.phase}:${st.version ?? ''}`;
  if (hiddenFor && hiddenFor !== key) hiddenFor = '';
  const text = statusText(st, asked, APP_VERSION);
  // The asked check has its result: later changes are told as by themselves.
  if (!st.enabled || st.phase === 'uptodate' || st.phase === 'ready' || st.phase === 'failed') asked = false;
  clearTimeout(fade);
  if (!text || hiddenFor === key) return hideBar(BAR);
  const onClose = () => (hiddenFor = key);
  if (!st.enabled) {
    showBar(BAR, { text, actions: [{ label: 'Stránka s verzemi', primary: true, run: () => void openReleases() }], onClose });
    return;
  }
  if (st.phase === 'downloading') {
    const p = percent(st);
    const message = `Stahuje se nová verze${st.version ? ` ${st.version}` : ''}…`;
    showBar(BAR, { text: message, progress: p, detail: p !== null ? `${p} %` : st.got ? megabytes(st.got) : '', onClose });
    return;
  }
  if (st.phase === 'ready') {
    showBar(BAR, { text, actions: [{ label: 'Restartovat a nainstalovat', primary: true, run: () => void restart() }], onClose });
    return;
  }
  showBar(BAR, { text, onClose });
  // „Máte nejnovější verzi“ goes by itself; a failure stays until closed.
  if (st.phase === 'uptodate') fade = setTimeout(() => hideBar(BAR), 8000);
}

/** „Zkontrolovat aktualizace“: always tells the result. */
export async function checkNow(): Promise<void> {
  asked = true;
  hiddenFor = '';
  const seen = events;
  try {
    const st = parseStatus(await invoke('update_check'));
    // The check's result came as an event first (e.g. failed at once, offline): that one stays.
    if (events === seen) render(st);
  } catch {
    render({ enabled: last.enabled, phase: 'failed', message: 'aplikace neodpověděla' });
  }
}

/** A window refused to close after „Restartovat“: the update waits for the next close, without a restart. */
export async function cancelRestart(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('update_restart_cancel');
  } catch {
    /* nothing to cancel */
  }
}

async function autoCheck(): Promise<void> {
  if (!dueForCheck(Date.now(), getSetting('updatesLastCheck'), getSetting('updatesAuto'))) return;
  try {
    const seen = events;
    const st = parseStatus(await invoke('update_check'));
    if (events === seen) render(st);
  } catch {
    /* tried again at the next tick */
  }
}

/** Desktop: the state now, the app's events, and the checks by themselves. */
export async function startUpdates(): Promise<void> {
  if (!isTauri()) return;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    await listen(UPDATE_EVENT, (e) => {
      events++;
      const st = parseStatus(e.payload);
      // The next check by itself counts from a result (a failure is tried again at a later tick).
      if (checkDone(st)) setSetting('updatesLastCheck', Date.now());
      render(st);
    });
    const st = parseStatus(await invoke('update_status'));
    render(st);
    if (!st.enabled) return;
    setTimeout(() => void autoCheck(), FIRST_DELAY);
    setInterval(() => void autoCheck(), TICK);
  } catch {
    /* no updates in this window */
  }
}
