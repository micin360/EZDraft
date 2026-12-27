/**
 * The dialog „Přehled postupu“ (#357, D-182): the report of a period (Dnes / Tento týden / Posledních 7 dní /
 * vlastní) with „Kopírovat“ and „Poslat do chatu“; the project's switch „Jednou týdně poslat přehled do chatu“
 * (the team's – a project option, a step of the editor's Zpět / Znovu); the writing reminder of this device
 * (days, time, today's goal of words – only while the app runs).
 */
import { openModal } from './focusreturn';
import { pluralForm } from './workspacestatus';
import { DAY_NAMES, dayStart, GOAL_MAX, PERIOD_LABELS, periodRange, type Period, type ReminderPrefs } from './progress';

export interface ProgressViewHost {
  /** The report's text for a period. */
  report(from: number, to: number): string;
  /** The report was copied or sent: its numbers are the next comparison's. */
  reported(): void;
  copy(text: string): Promise<boolean>;
  /** Sends into the chat; false = not sent (said by the host). */
  sendToChat(text: string): Promise<boolean>;
  /** null = the chat may be written; else why not. */
  chatBlocked(): string | null;
  weekly(): boolean;
  setWeekly(on: boolean): void;
  reminder(): ReminderPrefs;
  setReminder(r: ReminderPrefs): void;
  wordsToday(): number;
  say(t: string): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const dateValue = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const parseDate = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(t) ? t : null;
};

/** „Dnes zatím napsáno v tomto zařízení: 1 slovo.“ / „2 slova“ / „1 234 slov“ (#485). */
export const todayText = (n: number) => `Dnes zatím napsáno v tomto zařízení: ${n.toLocaleString('cs-CZ')} ${pluralForm(n, 'slovo', 'slova', 'slov')}.`;

export class ProgressView {
  readonly dlg: HTMLDialogElement;
  private period: HTMLSelectElement;
  private from: HTMLInputElement;
  private to: HTMLInputElement;
  private custom: HTMLElement;
  private out: HTMLPreElement;
  private sendBtn: HTMLButtonElement;
  private weekly: HTMLInputElement;
  private remOn: HTMLInputElement;
  private remDays: HTMLInputElement[];
  private remTime: HTMLInputElement;
  private remGoal: HTMLInputElement;
  private today: HTMLElement;

  constructor(private host: ProgressViewHost) {
    const d = (this.dlg = h('dialog', 'progress-dialog'));
    d.id = 'dlg-progress';
    d.setAttribute('aria-labelledby', 'dlg-progress-title');
    const form = h('form');
    form.method = 'dialog';
    const title = h('h2', '', 'Přehled postupu');
    title.id = 'dlg-progress-title';

    const row = h('div', 'pg-row');
    const pl = h('label', '', 'Období ');
    this.period = h('select');
    for (const p of Object.keys(PERIOD_LABELS) as Period[]) {
      const o = h('option', '', PERIOD_LABELS[p]);
      o.value = p;
      this.period.append(o);
    }
    this.period.value = 'week';
    pl.append(this.period);
    this.custom = h('span', 'pg-custom');
    this.from = h('input');
    this.from.type = 'date';
    this.from.setAttribute('aria-label', 'Od');
    this.to = h('input');
    this.to.type = 'date';
    this.to.setAttribute('aria-label', 'Do');
    this.custom.append(this.from, document.createTextNode(' – '), this.to);
    row.append(pl, this.custom);
    this.out = h('pre', 'pg-out');
    this.out.setAttribute('aria-live', 'polite');
    this.out.tabIndex = 0;
    const acts = h('div', 'pg-acts');
    const copy = h('button', 'btn', 'Kopírovat');
    copy.type = 'button';
    copy.addEventListener('click', () => void this.copy());
    this.sendBtn = h('button', 'btn', 'Poslat do chatu');
    this.sendBtn.type = 'button';
    this.sendBtn.addEventListener('click', () => void this.send());
    acts.append(copy, this.sendBtn);

    const wk = h('label', 'pg-check');
    this.weekly = h('input');
    this.weekly.type = 'checkbox';
    this.weekly.addEventListener('change', () => this.host.setWeekly(this.weekly.checked));
    wk.append(this.weekly, document.createTextNode(' Jednou týdně poslat přehled týmu do chatu automaticky (nastavení projektu – pošle ho první, kdo projekt v novém týdnu otevře, jen jednou)'));

    const rem = h('fieldset', 'pg-rem');
    rem.append(h('legend', '', 'Připomínka psaní (jen v tomto zařízení a jen při spuštěné aplikaci)'));
    const on = h('label', 'pg-check');
    this.remOn = h('input');
    this.remOn.type = 'checkbox';
    on.append(this.remOn, document.createTextNode(' Připomínat'));
    const days = h('span', 'pg-days');
    days.setAttribute('role', 'group');
    days.setAttribute('aria-label', 'Dny');
    this.remDays = DAY_NAMES.map((n, i) => {
      const l = h('label', 'pg-day');
      const c = h('input');
      c.type = 'checkbox';
      c.value = String(i + 1);
      l.append(c, document.createTextNode(` ${n}`));
      days.append(l);
      return c;
    });
    const tl = h('label', 'pg-field', 'v ');
    this.remTime = h('input');
    this.remTime.type = 'time';
    tl.append(this.remTime);
    const gl = h('label', 'pg-field', 'když dnes nemám aspoň ');
    this.remGoal = h('input');
    this.remGoal.type = 'number';
    this.remGoal.min = '1';
    this.remGoal.max = String(GOAL_MAX);
    this.remGoal.className = 'pg-goal';
    gl.append(this.remGoal, document.createTextNode(' slov'));
    this.today = h('p', 'pg-today');
    rem.append(on, days, tl, gl, this.today);
    for (const x of [this.remOn, this.remTime, this.remGoal, ...this.remDays]) x.addEventListener('change', () => this.saveReminder());

    const close = h('button', 'btn primary', 'Zavřít');
    close.value = 'close';
    const foot = h('div', 'dlg-actions');
    foot.append(close);
    form.append(title, row, this.out, acts, wk, rem, foot);
    d.append(form);
    for (const x of [this.period, this.from, this.to]) x.addEventListener('change', () => this.render());
    // Enter in a field never closes the dialog.
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault();
        (e.target as HTMLElement).dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    document.body.append(d);
  }

  open() {
    const now = Date.now();
    if (!this.from.value) this.from.value = dateValue(now - 6 * 86400000);
    if (!this.to.value) this.to.value = dateValue(now);
    const r = this.host.reminder();
    this.remOn.checked = r.on;
    this.remDays.forEach((c, i) => (c.checked = r.days.includes(i + 1)));
    this.remTime.value = r.time;
    this.remGoal.value = String(r.goal);
    this.render();
    if (!this.dlg.open) openModal(this.dlg);
    this.period.focus();
  }

  /** The project changed while open: the report and the switch follow. */
  refresh() {
    if (this.dlg.open) this.render();
  }

  private range(): { from: number; to: number } {
    const p = this.period.value as Period;
    const a = parseDate(this.from.value);
    const b = parseDate(this.to.value);
    const now = Date.now();
    return periodRange(p, now, a !== null && b !== null ? { from: a, to: Math.min(now, dayStart(b) + 86400000 - 1) } : undefined);
  }

  private render() {
    this.custom.hidden = this.period.value !== 'custom';
    const r = this.range();
    this.out.textContent = this.host.report(r.from, r.to);
    const why = this.host.chatBlocked();
    this.sendBtn.disabled = !!why;
    this.sendBtn.title = why ?? 'Poslat přehled jako zprávu do chatu projektu';
    this.weekly.checked = this.host.weekly();
    this.weekly.disabled = !!why;
    this.today.textContent = todayText(this.host.wordsToday());
  }

  private saveReminder() {
    const goal = Math.round(Number(this.remGoal.value));
    this.host.setReminder({
      on: this.remOn.checked,
      days: this.remDays.filter((c) => c.checked).map((c) => Number(c.value)),
      time: /^\d{2}:\d{2}$/.test(this.remTime.value) ? this.remTime.value : '18:00',
      goal: Number.isFinite(goal) && goal >= 1 ? Math.min(goal, GOAL_MAX) : 500,
    });
    const r = this.host.reminder();
    this.remGoal.value = String(r.goal);
    this.remTime.value = r.time;
  }

  private async copy() {
    if (await this.host.copy(this.out.textContent ?? '')) {
      this.host.reported();
      this.host.say('Přehled je zkopírovaný.');
    } else this.host.say('Přehled se nepodařilo zkopírovat – označte text a zkopírujte ho ručně.');
  }

  private async send() {
    if (await this.host.sendToChat(this.out.textContent ?? '')) {
      this.host.reported();
      this.host.say('Přehled je v chatu.');
    }
  }
}
