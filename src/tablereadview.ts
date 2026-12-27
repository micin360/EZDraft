/**
 * „Čtená zkouška“ (#336, D-163): reads the script aloud with the device's own voices (Web Speech API),
 * from the caret on – the read element highlighted and scrolled into view, scene after scene; pause,
 * resume, stop, previous / next element and the rate. The player is a small bar over the status bar; the
 * „Hlasy čtené zkoušky“ dialog sets the narrator's and each character's voice and pitch and what is read.
 * The logic is in tableread.ts.
 *
 * Only the device's voices are used (`localService`): an online voice would send the script's text out.
 * Nothing here changes the script: there is no step of Zpět / Znovu. The voices chosen by hand are a
 * preference of this device (settings.ts `tableRead`, D-067), per project – keyed by the project's id
 * (`meta.pid`), which is made the first time a voice is chosen by hand (in a read-only project without
 * one the choice holds until the project is closed).
 */
import { openModal } from './focusreturn';
import type { Block } from './types';
import {
  autoVoices,
  charactersOf,
  chunks,
  indexAfter,
  nextItem,
  own as ownEntry,
  readItem,
  PITCH_CHOICES,
  platformOf,
  RATES,
  resolvePick,
  voiceLabel,
  voiceMessage,
  voicePool,
  withMovedKey,
  withoutLocation,
  withoutHand,
  withAuto,
  hasHand,
  locVoicesKey,
  withVoice,
  type ProjectVoices,
  type ReadItem,
  type TableReadPrefs,
  type VoiceInfo,
  type VoicePick,
} from './tableread';
import { getSetting, onSetting, setSetting } from './settings';
import { registerCommands } from './commands';

/** The shortcut of „přehrát / pozastavit“ as shown (tooltips, the palette, the menu). */
export const TABLE_READ_KEY = 'Ctrl+Shift+Mezerník';
/** How long a piece may take to start before the voice is taken as not answering. */
export const START_TIMEOUT_MS = 10000;
/**
 * How long a `speak()` waits after our own `cancel()` (#524). Chromium (WebView2 on Windows too) may take
 * an utterance spoken right after a cancel as begun – `onstart` comes, `speaking` is true – and yet say
 * nothing (crbug.com/924503; the same reported for Firefox, bug 1522074): resuming after a pause, skipping
 * or a sample stayed silent. The cancel settles first; a speak long after it goes at once.
 */
export const CANCEL_SETTLE_MS = 300;
/** How long the voices may take to load (they come asynchronously – verified in WebView2). */
const VOICES_WAIT_MS = 2000;
/** The script's language when the host doesn't tell it. */
const LANG = 'cs';

/** What the view needs of an utterance (SpeechSynthesisUtterance). */
export interface UtteranceLike {
  text: string;
  lang: string;
  voice: SpeechSynthesisVoice | null;
  pitch: number;
  rate: number;
  onstart: ((e: Event) => void) | null;
  onend: ((e: Event) => void) | null;
  onerror: ((e: Event & { error?: string }) => void) | null;
}

/** What the view needs of `speechSynthesis` (a fake in the tests). */
export interface SynthLike {
  speak(u: UtteranceLike): void;
  cancel(): void;
  getVoices(): (VoiceInfo & SpeechSynthesisVoice)[];
  /** Whether something is spoken or waits to be (unknown = taken as yes). */
  readonly speaking?: boolean;
  readonly pending?: boolean;
  addEventListener?(type: 'voiceschanged', fn: () => void): void;
  removeEventListener?(type: 'voiceschanged', fn: () => void): void;
}

export interface TableReadHost {
  /** The script now (read live: it may be edited while it is read). */
  blocks(): readonly Block[];
  /** The caret's element index; null = the caret isn't in the script. */
  caretIndex(): number | null;
  /** The element on screen (to highlight); null = not drawn now. */
  blockEl(id: string): HTMLElement | null;
  /** The project's id (`meta.pid`), null = none yet. */
  projectKey(): string | null;
  /** Makes the project's id when it has none (an invisible change, saved as usual); null = can't (read-only). */
  ensureProjectKey(): string | null;
  /** Whether the project can be changed (it can get an id). */
  writable(): boolean;
  /** A short message (the app's message bar). */
  say(msg: string): void;
  /** Whether the script is on screen (reading follows it; elsewhere it stops). */
  scriptOnScreen(): boolean;
  /** Where the project is (`locKeyOf`, null = not saved anywhere): its voices go with it when the app deletes it there. */
  location?(): string | null;
  /** The script's language (#303, „cs“ / „en“): the voices of that language are used. */
  lang?(): string;
}

export interface SpeechApi {
  synth: SynthLike;
  utter(text: string): UtteranceLike;
  /** The user agent and touch points (the hint where voices are added). */
  ua?: string;
  touchPoints?: number;
  /** How long a piece may take to start (START_TIMEOUT_MS; shorter in the tests). */
  startTimeoutMs?: number;
  /** How long a speak waits after a cancel (CANCEL_SETTLE_MS; 0 in most tests). */
  settleMs?: number;
}

/** The app deleted the project at a place (moved to the Drive trash): its voices on this device go too (D-163). */
export function forgetVoicesAt(loc: string): void {
  const prefs = getSetting('tableRead');
  const next = withoutLocation(prefs, loc);
  if (next !== prefs) setSetting('tableRead', next);
}

function browserSpeech(): SpeechApi | null {
  const w = globalThis as unknown as { speechSynthesis?: SynthLike; SpeechSynthesisUtterance?: new (t: string) => UtteranceLike; navigator?: Navigator };
  if (!w.speechSynthesis || typeof w.SpeechSynthesisUtterance !== 'function') return null;
  const U = w.SpeechSynthesisUtterance;
  return { synth: w.speechSynthesis, utter: (t) => new U(t), ua: w.navigator?.userAgent ?? '', touchPoints: w.navigator?.maxTouchPoints ?? 0 };
}

type Voice = VoiceInfo & SpeechSynthesisVoice;
type Who = { narrator: true } | { char: string };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export class TableReadView {
  readonly bar: HTMLElement;
  readonly dlg: HTMLDialogElement;
  private speech: SpeechApi | null;
  private state: 'idle' | 'playing' | 'paused' = 'idle';
  /** The element being read, its pieces and the piece now. */
  private cur: { item: ReadItem; parts: string[]; part: number } | null = null;
  /** Bumped on every stop / pause / skip: events of an older utterance are ignored. */
  private gen = 0;
  private watchdog: ReturnType<typeof setTimeout> | 0 = 0;
  /** When our last `cancel()` was (Date.now()): a speak waits until it settles (CANCEL_SETTLE_MS). */
  private lastCancel = -Infinity;
  private lit: HTMLElement | null = null;
  /** Voices chosen by hand in a project that has no id and can't get one (read-only): until it is closed. */
  private session: ProjectVoices = { t: 0, chars: {} };
  private toldMissing = false;
  /** A start waiting for the voices: a second press joins it (never two readings at once). */
  private starting: Promise<void> | null = null;
  /** Bumped by stop / another project: a start still waiting for the voices doesn't begin. */
  private startGen = 0;
  /** The automatic voices given while this project is open: kept (D-163 – an added character changes no other one). */
  private autoMem = new Map<string, VoicePick>();
  /** The automatic voices stored on the device were read into autoMem (once per opened project with a key). */
  private autoLoaded = false;
  private savingAuto = false;
  /** The project key last seen while this project is open (its voices follow a changed id). */
  private prevKey: string | null = null;
  private statusEl: HTMLElement;
  private warnEl: HTMLButtonElement;
  private playBtn: HTMLButtonElement;
  private rateSel: HTMLSelectElement;

  constructor(
    private host: TableReadHost,
    speech: SpeechApi | null = browserSpeech(),
    /** Where the player goes: the status bar (after the sprint, its place in the layout – it never covers
     *  the script, the panels or the messages); none = the end of the page (tests). */
    mount: HTMLElement | null = null,
  ) {
    this.speech = speech;
    // ---- the player (a group of the status bar)
    const bar = el('span', 'tr-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Čtená zkouška');
    bar.hidden = true;
    const btn = (act: string, label: string, title: string, keys?: string) => {
      const b = el('button', 'btn tr-btn', label);
      b.type = 'button';
      b.dataset.act = act;
      b.title = title;
      b.setAttribute('aria-label', title);
      if (keys) b.setAttribute('aria-keyshortcuts', keys);
      return b;
    };
    this.playBtn = btn('toggle', '⏸', `Pozastavit (${TABLE_READ_KEY})`, 'Control+Shift+Space');
    const prev = btn('prev', '⏮', 'Předchozí prvek');
    const next = btn('next', '⏭', 'Další prvek');
    const stop = btn('stop', '⏹', 'Zastavit (Esc)', 'Escape');
    const rateLabel = el('label', 'tr-rate');
    rateLabel.append(el('span', 'tr-k', 'Rychlost'));
    this.rateSel = el('select');
    for (const r of RATES) {
      const o = el('option', undefined, `${String(r).replace('.', ',')}×`);
      o.value = String(r);
      this.rateSel.append(o);
    }
    rateLabel.append(this.rateSel);
    const voices = btn('voices', 'Hlasy…', 'Hlasy čtené zkoušky');
    voices.setAttribute('aria-label', 'Hlasy čtené zkoušky…');
    this.statusEl = el('span', 'tr-now-text');
    this.statusEl.setAttribute('aria-live', 'polite');
    // Reading with a voice of another language: a mark whose tooltip (and click) says why – never a long
    // text in the status bar.
    this.warnEl = btn('warn', '⚠', '');
    this.warnEl.classList.add('tr-warn');
    this.warnEl.hidden = true;
    bar.append(this.playBtn, prev, next, stop, rateLabel, voices, this.warnEl, this.statusEl);
    bar.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'toggle') this.toggle();
      else if (act === 'prev') this.step(-1);
      else if (act === 'next') this.step(1);
      else if (act === 'stop') this.stop();
      else if (act === 'voices') this.openVoices();
      else if (act === 'warn' && this.warnEl.title) this.host.say(this.warnEl.title);
    });
    this.rateSel.addEventListener('change', () => this.setPrefs({ ...this.prefs(), rate: Number(this.rateSel.value) }));
    this.bar = bar;
    const after = mount?.querySelector('#st-sprint');
    if (after) after.after(bar);
    else (mount ?? document.body).append(bar);

    // ---- the voices dialog (static markup; names and voices go in through textContent / value)
    const d = document.createElement('dialog');
    d.className = 'tr-dialog';
    d.setAttribute('aria-labelledby', 'tr-title');
    d.innerHTML = `
      <form method="dialog" class="tr-form">
        <h2 id="tr-title">Hlasy čtené zkoušky</h2>
        <p class="tr-warn" hidden></p>
        <div class="tr-table-wrap"><table class="tr-table">
          <thead><tr><th scope="col">Kdo čte</th><th scope="col">Hlas</th><th scope="col">Výška</th><th scope="col"><span class="tr-sr">Vyzkoušet</span></th></tr></thead>
          <tbody></tbody>
        </table></div>
        <p class="tr-empty muted small" hidden>Ve scénáři zatím nejsou postavy – čte jen vypravěč.</p>
        <fieldset class="tr-opts">
          <legend>Co se čte</legend>
          <label><input type="checkbox" name="heads"> Záhlaví scén a nové akty</label>
          <label><input type="checkbox" name="parens"> Poznámky (parentetiky)</label>
          <label><input type="checkbox" name="trans"> Přechody</label>
          <label><input type="checkbox" name="next"> Pokračovat další scénou</label>
        </fieldset>
        <p class="tr-note muted small">Postavy dostanou hlasy automaticky střídáním hlasů zařízení (a výšky hlasu, když je hlasů málo) – ruční volbu můžete změnit. Používají se jen hlasy tohoto zařízení, text scénáře se nikam neposílá. Volba platí pro tento projekt v tomto zařízení.</p>
        <p class="tr-ro muted small" hidden>Projekt je jen pro čtení – ruční volba hlasů platí do jeho zavření.</p>
        <div class="dlg-actions">
          <button type="button" class="btn" data-act="reset">Obnovit automatické</button>
          <button class="btn primary" value="close">Zavřít</button>
        </div>
      </form>`;
    this.dlg = d;
    d.addEventListener('click', (e) => {
      if (e.target === d) return d.close();
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (b?.dataset.act === 'reset') this.resetVoices();
      else if (b?.dataset.act === 'try') this.tryVoice(b.dataset.who === '' ? { narrator: true } : { char: b.dataset.who ?? '' });
    });
    d.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement | HTMLSelectElement;
      if (t instanceof HTMLInputElement && t.type === 'checkbox') {
        this.setPrefs({ ...this.prefs(), [t.name]: t.checked });
        return;
      }
      const tr = t.closest<HTMLElement>('tr[data-who]');
      if (tr) this.chooseVoice(tr);
    });
    document.body.append(d);

    // Esc stops reading – not under a dialog or a menu, and not when someone else took the key first.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.state === 'idle' || e.defaultPrevented) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      this.stop();
    });
    this.speech?.synth.addEventListener?.('voiceschanged', () => {
      if (this.dlg.open) this.fillVoices();
    });
    onSetting('tableRead', () => this.paintBar());

    const active = () => this.state !== 'idle';
    registerCommands([
      { id: 'tableread.toggle', label: 'Čtená zkouška: přehrát od kurzoru / pozastavit', group: 'Scénář', keys: TABLE_READ_KEY, keywords: 'table read předčítat číst nahlas hlasy řeč tts', when: { script: true }, run: () => this.toggle() },
      { id: 'tableread.stop', label: 'Čtená zkouška: zastavit', group: 'Scénář', keys: 'Esc', keywords: 'table read stop', enabled: active, run: () => this.stop() },
      { id: 'tableread.next', label: 'Čtená zkouška: další prvek', group: 'Scénář', keywords: 'table read přeskočit', enabled: active, run: () => this.step(1) },
      { id: 'tableread.prev', label: 'Čtená zkouška: předchozí prvek', group: 'Scénář', keywords: 'table read zpět', enabled: active, run: () => this.step(-1) },
      { id: 'tableread.voices', label: 'Hlasy čtené zkoušky…', group: 'Scénář', keywords: 'table read hlasy postav vypravěč rychlost', when: { script: true }, run: () => this.openVoices() },
    ]);
  }

  // ------------------------------------------------------------------ public

  get active(): boolean {
    return this.state !== 'idle';
  }

  get playing(): boolean {
    return this.state === 'playing';
  }

  /** Plays from the caret, pauses, or resumes. */
  toggle(): void {
    if (this.state === 'playing') this.pause();
    else if (this.state === 'paused') this.resume();
    else void this.play();
  }

  /** Starts reading at the caret (at the start of the script when the caret isn't in it). */
  play(): Promise<void> {
    if (this.state !== 'idle') return Promise.resolve();
    if (!this.starting) this.starting = this.start(++this.startGen).finally(() => (this.starting = null));
    return this.starting;
  }

  private async start(my: number): Promise<void> {
    if (!this.speech) {
      this.host.say(voiceMessage({ pool: [], all: [], missingLang: false, onlineOnly: false }, this.platform(), false)!.text);
      return;
    }
    const pool = await this.loadPool();
    if (my !== this.startGen) return; // stopped (Esc, another project) while the voices loaded
    const msg = voiceMessage(pool, this.platform(), true, this.lang());
    if (msg?.blocking) {
      this.host.say(msg.text);
      return;
    }
    if (msg && !this.toldMissing) {
      this.toldMissing = true;
      this.host.say(msg.text);
    }
    this.warnEl.title = msg?.text ?? '';
    this.warnEl.setAttribute('aria-label', msg?.text ?? '');
    this.warnEl.hidden = !msg;
    const blocks = this.host.blocks();
    const item = nextItem(blocks, this.host.caretIndex() ?? 0, this.prefs());
    if (!item) {
      this.host.say('Od kurzoru už není co číst.');
      return;
    }
    // Whatever this app's voice still says (a sample) ends first – no cancel when nothing does (#524).
    this.halt(true);
    this.touchProject();
    this.state = 'playing';
    this.begin(item);
  }

  /** The project's hand-chosen voices were used now (the oldest are forgotten past PROJECTS_MAX). */
  private touchProject() {
    const key = this.keyNow();
    const prefs = this.prefs();
    const p = key ? ownEntry(prefs.projects, key) : undefined;
    if (key && p) setSetting('tableRead', { ...prefs, projects: { ...prefs.projects, [key]: { ...p, t: Date.now(), ...this.locOf() } } });
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.halt();
    this.state = 'paused';
    this.paintBar();
  }

  /** Goes on from the start of the piece that was interrupted. */
  resume(): void {
    if (this.state !== 'paused' || !this.cur) return;
    // A sample of „Vyzkoušet“ still speaking ends first; the pause already stopped the voice – no cancel
    // again right before the speak (#524: the piece would start without a sound).
    this.halt(true);
    this.state = 'playing';
    // The element may have been edited or deleted during the pause: read what is there now.
    const blocks = this.host.blocks();
    const at = blocks.findIndex((b) => b.id === this.cur!.item.blockId);
    const item = at >= 0 ? readItem(blocks, at, this.prefs()) : null;
    if (!item) {
      this.cur.part = this.cur.parts.length; // nothing of it left: go on after it
      this.afterPart();
      return;
    }
    const parts = chunks(item.text);
    if (item.text !== this.cur.item.text) this.cur = { item, parts, part: Math.min(this.cur.part, parts.length - 1) };
    this.speakPart();
  }

  stop(): void {
    this.startGen++;
    if (this.state === 'idle') return;
    this.halt();
    this.state = 'idle';
    this.cur = null;
    this.light(null);
    this.paintBar();
  }

  /** The previous / next element (also while paused – it stays paused there). */
  step(dir: 1 | -1): void {
    if (!this.cur) return;
    const blocks = this.host.blocks();
    const at = blocks.findIndex((b) => b.id === this.cur!.item.blockId);
    // A deleted element: the one now at its place is the next (indexAfter), the one before it the previous.
    const from = at >= 0 ? at + dir : dir === 1 ? indexAfter(blocks, this.cur.item.blockId, this.cur.item.index) : this.cur.item.index - 1;
    const item = nextItem(blocks, from, this.prefs(), dir);
    if (!item) return;
    const paused = this.state === 'paused';
    this.halt();
    this.begin(item, paused);
  }

  /** Puts the highlight back (the editor may have drawn the element anew). */
  repaint(): void {
    // The script left the screen (another workspace): reading stops now, not at the end of the element.
    if (this.state !== 'idle' && !this.host.scriptOnScreen()) return this.stop();
    if (this.cur) this.light(this.host.blockEl(this.cur.item.blockId));
    this.keyNow(); // follows a changed project id (a colleague's change, a restored version)
  }

  /** Another project was opened, or the script left the screen: reading stops; hand choices without an id are forgotten. */
  projectChanged(): void {
    this.stop();
    this.session = { t: 0, chars: {} };
    this.autoMem.clear();
    this.autoLoaded = false;
    this.prevKey = null;
    if (this.dlg.open) this.dlg.close();
  }

  openVoices(): void {
    this.fillVoices();
    if (!this.dlg.open) openModal(this.dlg);
    void this.loadPool().then(() => this.dlg.open && this.fillVoices());
  }

  // ------------------------------------------------------------------ reading

  private prefs(): TableReadPrefs {
    return getSetting('tableRead');
  }

  private setPrefs(p: TableReadPrefs) {
    if (!setSetting('tableRead', p)) this.host.say('Volbu nešlo v zařízení uložit – platí do zavření aplikace.');
  }

  private lang(): string {
    return this.host.lang?.() ?? LANG;
  }

  private platform() {
    return platformOf(this.speech?.ua ?? '', this.speech?.touchPoints ?? 0);
  }

  private voices(): Voice[] {
    try {
      return this.speech?.synth.getVoices() ?? [];
    } catch {
      return [];
    }
  }

  /** The voices, waiting a moment for them when there are none yet (they load asynchronously). */
  private async loadPool() {
    if (!this.voices().length && this.speech) {
      const synth = this.speech.synth;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          synth.removeEventListener?.('voiceschanged', done);
          resolve();
        };
        const t = setTimeout(done, VOICES_WAIT_MS);
        synth.addEventListener?.('voiceschanged', done);
      });
    }
    return voicePool(this.voices(), this.lang());
  }

  /** The voices chosen by hand in the open project. */
  private own(): ProjectVoices {
    const key = this.keyNow();
    return key ? (ownEntry(this.prefs().projects, key) ?? { t: 0, chars: {} }) : this.session;
  }

  /**
   * The project's key now. When it changed under the open project (a colleague's change, a version without
   * an id, the id made after its sharing), the voices chosen by hand go over to it – only when it has none
   * of its own; the voices chosen in a read-only project without a key go over when it gets one.
   */
  private keyNow(): string | null {
    const key = this.host.projectKey();
    if (!key) return null;
    let prefs = this.prefs();
    if (this.prevKey && this.prevKey !== key) prefs = withMovedKey(prefs, this.prevKey, key, Date.now());
    const sess = this.session;
    const had = ownEntry(prefs.projects, key);
    if ((sess.narrator || Object.keys(sess.chars).length) && !hasHand(had)) {
      prefs = { ...prefs, projects: { ...prefs.projects, [key]: { t: Date.now(), ...this.locOf(), ...(sess.narrator ? { narrator: sess.narrator } : {}), chars: { ...sess.chars }, ...(had?.auto ? { auto: had.auto } : {}) } } };
    }
    this.session = { t: 0, chars: {} };
    if (prefs !== this.prefs()) setSetting('tableRead', prefs);
    this.prevKey = key;
    return key;
  }

  private locOf(): { l?: string } {
    const l = this.host.location?.() ?? null;
    return l ? { l } : {};
  }

  /** Who reads with what now: the automatic voices with the hand-chosen ones over them. */
  private cast(blocks: readonly Block[] = this.host.blocks()) {
    const pool = voicePool(this.voices(), this.lang());
    const chars = charactersOf(blocks);
    this.loadAuto();
    const auto = autoVoices(pool.pool, chars, this.autoMem);
    // The first voice given stays remembered (a voice missing for a while or another language of the
    // script gives a stand-in now, never a new remembered one).
    for (const [c, p] of auto.chars) if (!this.autoMem.has(c)) this.autoMem.set(c, p);
    if (pool.pool.length) this.saveAuto();
    return { pool, chars, auto, own: this.own() };
  }

  /**
   * Where the automatic voices are kept on the device: under the project's key, or – a project without an
   * id – under its place (nothing is written to the project for them). Unsaved and without an id = nowhere.
   */
  private autoKeys(): { key: string | null; loc: string | null; locKey: string | null } {
    const loc = this.host.location?.() ?? null;
    const locKey = loc ? locVoicesKey(loc) : null; // too long a place: nowhere
    return { key: this.keyNow() ?? locKey, loc, locKey };
  }

  /** The automatic voices given earlier in this project on this device (once per opened project). */
  private loadAuto() {
    if (this.autoLoaded) return;
    const { key, loc, locKey } = this.autoKeys();
    if (!key) return;
    this.autoLoaded = true;
    const projects = this.prefs().projects;
    const byLoc = locKey ? ownEntry(projects, locKey) : undefined;
    const mine = byLoc && byLoc.l === loc ? byLoc : undefined; // the place's entry, never another one's of the same hash
    // Kept by its place before the project got an id: the same voices.
    const stored = (key === locKey ? mine : ownEntry(projects, key))?.auto ?? mine?.auto;
    for (const [name, p] of Object.entries(stored ?? {})) if (!this.autoMem.has(name)) this.autoMem.set(name, p);
  }

  /** The automatic voices given now go to the device (only when something new was given). */
  private saveAuto() {
    // A write tells the player (paintBar → cast): never again from inside it.
    if (this.savingAuto) return;
    const { key, loc, locKey } = this.autoKeys();
    if (!key) return;
    let prefs = this.prefs();
    const there = key === locKey ? ownEntry(prefs.projects, key) : undefined;
    if (there && there.l !== loc) {
      // Another place of the same hash: its entry gives way.
      const projects = { ...prefs.projects };
      delete projects[key];
      prefs = { ...prefs, projects };
    }
    prefs = withAuto(prefs, key, this.autoMem, Date.now(), loc);
    // The project got an id: its voices kept by its place are not needed any more.
    const byLoc = locKey && locKey !== key ? ownEntry(prefs.projects, locKey) : undefined;
    if (byLoc && byLoc.l === loc && !hasHand(byLoc)) {
      const projects = { ...prefs.projects };
      delete projects[locKey!];
      prefs = { ...prefs, projects };
    }
    // Unchanged, or the entry would not stay (older than PROJECTS_MAX others – a clock set back): no write.
    if (prefs === this.prefs() || !ownEntry(prefs.projects, key)) return;
    this.savingAuto = true;
    try {
      setSetting('tableRead', prefs);
    } finally {
      this.savingAuto = false;
    }
  }

  private pickFor(speaker: string | null, blocks: readonly Block[]): VoicePick | null {
    const { pool, auto, own } = this.cast(blocks);
    if (speaker === null) return resolvePick(own.narrator, auto.narrator, pool.all);
    // A speaker without a cue among the characters (dialogue at the very top): the next automatic voice.
    const a = auto.chars.get(speaker) ?? autoVoices(pool.pool, [...auto.chars.keys(), speaker], this.autoMem).chars.get(speaker) ?? auto.narrator;
    return resolvePick(ownEntry(own.chars, speaker), a, pool.all);
  }

  private begin(item: ReadItem, paused = false) {
    this.cur = { item, parts: chunks(item.text), part: 0 };
    this.light(this.host.blockEl(item.blockId), true);
    if (paused) {
      this.state = 'paused';
      this.paintBar();
      return;
    }
    this.state = 'playing';
    this.speakPart();
  }

  private speakPart() {
    const cur = this.cur;
    if (!cur || !this.speech) return;
    this.paintBar();
    const blocks = this.host.blocks();
    const pick = this.pickFor(cur.item.speaker, blocks);
    const voice = this.deviceVoice(pick);
    if (!voice) {
      // Never without a voice: the browser's default one may be an online voice (the text would go out).
      this.stop();
      this.host.say('Hlas zařízení teď není k dispozici – čtená zkouška se zastavila. Zkontrolujte hlasy v „Hlasy čtené zkoušky“.');
      return;
    }
    const g = ++this.gen;
    const u = this.speech.utter(cur.parts[cur.part] ?? '');
    u.voice = voice;
    u.lang = voice.lang;
    u.pitch = pick?.pitch ?? 1;
    u.rate = this.prefs().rate;
    u.onstart = () => {
      if (g === this.gen) this.clearWatchdog();
    };
    u.onend = () => {
      if (g !== this.gen) return;
      this.clearWatchdog();
      this.afterPart();
    };
    u.onerror = (e) => {
      if (g !== this.gen) return;
      this.clearWatchdog();
      // Our own pause / skip / stop bumps `gen` first, so this is someone else's: the system, another app or tab.
      const cancelled = e.error === 'interrupted' || e.error === 'canceled';
      this.stop();
      this.host.say(cancelled ? 'Čtení přerušil systém nebo jiná aplikace – čtená zkouška se zastavila.' : `Předčítání se přerušilo – hlas ohlásil chybu (${e.error ?? 'neznámá'}).`);
    };
    this.clearWatchdog();
    this.watchdog = setTimeout(() => {
      if (g !== this.gen || this.state !== 'playing') return;
      this.stop();
      this.host.say('Hlas zařízení neodpovídá – čtená zkouška se zastavila. Zkuste jiný hlas v „Hlasy čtené zkoušky“.');
    }, this.speech.startTimeoutMs ?? START_TIMEOUT_MS);
    this.send(u, () => g === this.gen && this.state === 'playing');
  }

  /** Speaks an utterance, after our last cancel has settled (CANCEL_SETTLE_MS); `still` = it is still wanted then. */
  private send(u: UtteranceLike, still: () => boolean) {
    const speech = this.speech;
    if (!speech) return;
    const settle = speech.settleMs ?? CANCEL_SETTLE_MS;
    // Never longer than the wait itself (a clock set back meanwhile).
    const wait = Math.min(settle, settle - (Date.now() - this.lastCancel));
    if (wait <= 0) return speech.synth.speak(u);
    setTimeout(() => {
      if (still()) speech.synth.speak(u);
    }, wait);
  }

  /** The device voice of a pick; null = none here now (never an online voice). */
  private deviceVoice(pick: VoicePick | null): Voice | null {
    if (!pick) return null;
    return this.voices().find((v) => v.voiceURI === pick.voiceURI && v.localService !== false) ?? null;
  }

  private afterPart() {
    const cur = this.cur;
    if (!cur || this.state !== 'playing') return;
    if (cur.part + 1 < cur.parts.length) {
      cur.part++;
      this.speakPart();
      return;
    }
    if (!this.host.scriptOnScreen()) return this.stop();
    const blocks = this.host.blocks();
    const prefs = this.prefs();
    const item = nextItem(blocks, indexAfter(blocks, cur.item.blockId, cur.item.index), prefs, 1, !prefs.next);
    if (!item) {
      this.stop();
      this.host.say(prefs.next ? 'Čtená zkouška došla na konec scénáře.' : 'Čtená zkouška došla na konec scény.');
      return;
    }
    this.begin(item);
  }

  /**
   * Stops the voice now (pause, stop, skip): the utterance's own events no longer count. `ifBusy` = cancels
   * only when something is spoken or waits (before a speak: a needless cancel would delay it, see send).
   */
  private halt(ifBusy = false) {
    this.gen++;
    this.clearWatchdog();
    const synth = this.speech?.synth;
    if (!synth || (ifBusy && synth.speaking === false && synth.pending === false)) return;
    try {
      synth.cancel();
    } catch {
      /* nothing to stop */
    }
    this.lastCancel = Date.now();
  }

  private clearWatchdog() {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = 0;
  }

  /** The highlight on the read element; `scroll` = brought into view when it is outside. */
  private light(target: HTMLElement | null, scroll = false) {
    if (this.lit && this.lit !== target) this.lit.classList.remove('tr-now');
    this.lit = target;
    if (!target) return;
    target.classList.add('tr-now');
    if (!scroll || typeof target.scrollIntoView !== 'function') return;
    const r = target.getBoundingClientRect();
    const h = window.innerHeight || document.documentElement.clientHeight;
    if (r.top < 60 || r.bottom > h - 120) target.scrollIntoView({ block: 'center' });
  }

  private paintBar() {
    const on = this.state !== 'idle';
    this.bar.hidden = !on;
    document.body.classList.toggle('table-reading', on);
    const playing = this.state === 'playing';
    this.playBtn.textContent = playing ? '⏸' : '▶';
    const t = `${playing ? 'Pozastavit' : 'Pokračovat'} (${TABLE_READ_KEY})`;
    this.playBtn.title = t;
    this.playBtn.setAttribute('aria-label', t);
    this.rateSel.value = String(this.prefs().rate);
    if (!on || !this.cur) {
      this.statusEl.textContent = '';
      return;
    }
    const who = this.cur.item.speaker ?? 'Vypravěč';
    const pick = this.pickFor(this.cur.item.speaker, this.host.blocks());
    const v = pick ? this.voices().find((x) => x.voiceURI === pick.voiceURI) : undefined;
    this.statusEl.textContent = `${playing ? '' : 'Pozastaveno – '}${who}${v ? ` · ${v.name}` : ''}`;
  }

  // ------------------------------------------------------------------ the voices dialog

  private fillVoices() {
    const d = this.dlg;
    const { pool, chars, auto, own } = this.cast();
    const msg = voiceMessage(pool, this.platform(), !!this.speech, this.lang());
    const warn = d.querySelector<HTMLElement>('.tr-warn')!;
    warn.textContent = msg?.text ?? '';
    warn.hidden = !msg;
    const prefs = this.prefs();
    for (const k of ['heads', 'parens', 'trans', 'next'] as const) d.querySelector<HTMLInputElement>(`input[name="${k}"]`)!.checked = prefs[k];
    d.querySelector<HTMLElement>('.tr-ro')!.hidden = !!this.host.projectKey() || this.host.writable();
    d.querySelector<HTMLElement>('.tr-empty')!.hidden = chars.length > 0;
    const body = d.querySelector('tbody')!;
    body.replaceChildren();
    const row = (who: string | null, label: string, mine: VoicePick | undefined, a: VoicePick | null) => {
      const tr = el('tr');
      tr.dataset.who = who ?? '';
      const name = el('th', undefined, label);
      name.scope = 'row';
      const vSel = el('select');
      vSel.name = 'voice';
      vSel.setAttribute('aria-label', `Hlas – ${label}`);
      const autoV = a ? pool.all.find((v) => v.voiceURI === a.voiceURI) : undefined;
      const first = el('option', undefined, `Automaticky${autoV ? ` – ${autoV.name}` : ''}`);
      first.value = '';
      vSel.append(first);
      for (const v of pool.all) {
        const o = el('option', undefined, voiceLabel(v));
        o.value = v.voiceURI;
        vSel.append(o);
      }
      const pSel = el('select');
      pSel.name = 'pitch';
      pSel.setAttribute('aria-label', `Výška hlasu – ${label}`);
      const autoP = PITCH_CHOICES.find((p) => p.value === a?.pitch);
      const pf = el('option', undefined, `Automaticky${autoP ? ` – ${autoP.label.toLowerCase()}` : ''}`);
      pf.value = '';
      pSel.append(pf);
      for (const p of PITCH_CHOICES) {
        const o = el('option', undefined, p.label);
        o.value = String(p.value);
        pSel.append(o);
      }
      const has = !!mine && pool.all.some((v) => v.voiceURI === mine.voiceURI);
      vSel.value = has ? mine!.voiceURI : '';
      pSel.value = mine ? String(mine.pitch) : '';
      const tryBtn = el('button', 'btn', 'Vyzkoušet');
      tryBtn.type = 'button';
      tryBtn.dataset.act = 'try';
      tryBtn.dataset.who = who ?? '';
      tryBtn.setAttribute('aria-label', `Vyzkoušet hlas – ${label}`);
      tryBtn.disabled = !pool.pool.length;
      const cells = [vSel, pSel, tryBtn].map((c) => {
        const td = el('td');
        td.append(c);
        return td;
      });
      if (mine && !has) {
        const note = el('span', 'tr-gone small', 'Vybraný hlas v tomto zařízení není – čte se automatickým.');
        cells[0].append(note);
      }
      tr.append(name, ...cells);
      body.append(tr);
    };
    row(null, 'Vypravěč', own.narrator, auto.narrator);
    for (const c of chars) row(c, c, ownEntry(own.chars, c), auto.chars.get(c) ?? null);
  }

  private chooseVoice(tr: HTMLElement) {
    const who: Who = tr.dataset.who ? { char: tr.dataset.who } : { narrator: true };
    const vSel = tr.querySelector<HTMLSelectElement>('select[name="voice"]')!;
    const pSel = tr.querySelector<HTMLSelectElement>('select[name="pitch"]')!;
    const { auto } = this.cast();
    const a = 'narrator' in who ? auto.narrator : (auto.chars.get(who.char) ?? null);
    let pick: VoicePick | undefined;
    if (vSel.value || pSel.value) {
      const voiceURI = vSel.value || a?.voiceURI;
      if (voiceURI) pick = { voiceURI, pitch: pSel.value ? Number(pSel.value) : (a?.pitch ?? 1) };
    }
    this.storeVoice(who, pick);
    this.fillVoices();
    this.paintBar();
  }

  private storeVoice(who: Who, pick: VoicePick | undefined) {
    let key = this.keyNow();
    if (!key && pick && this.host.ensureProjectKey()) key = this.keyNow(); // the session's choices go over first
    if (!key) {
      if ('narrator' in who) {
        if (pick) this.session.narrator = pick;
        else delete this.session.narrator;
      } else if (pick) this.session.chars[who.char] = pick;
      else delete this.session.chars[who.char];
      return;
    }
    this.setPrefs(withVoice(this.prefs(), key, who, pick, Date.now(), this.host.location?.() ?? null));
  }

  private resetVoices() {
    const key = this.keyNow();
    this.session = { t: 0, chars: {} };
    if (key) this.setPrefs(withoutHand(this.prefs(), key));
    this.fillVoices();
    this.paintBar();
  }

  /** Says a sample with a voice (reading pauses first). */
  private tryVoice(who: Who) {
    if (!this.speech) return;
    if (this.state === 'playing') this.pause();
    const name = 'narrator' in who ? null : who.char;
    const pick = this.pickFor(name, this.host.blocks());
    const voice = this.deviceVoice(pick);
    if (!voice) {
      // Never the browser's default voice (it may be online).
      this.host.say('Na tomto zařízení teď není hlas, kterým by šlo ukázku přečíst.');
      return;
    }
    this.halt(true);
    const g = this.gen;
    const u = this.speech.utter(name ? `${name}. Takhle zní můj hlas.` : 'Vypravěč. Takhle zní hlas pro akci a záhlaví scén.');
    u.voice = voice;
    u.lang = voice.lang;
    u.pitch = pick?.pitch ?? 1;
    u.rate = this.prefs().rate;
    u.onstart = u.onend = u.onerror = null;
    // Right after the pause above: said once the cancel has settled (#524), unless reading went on meanwhile.
    this.send(u, () => g === this.gen);
  }
}
