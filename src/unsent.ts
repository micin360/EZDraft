/**
 * The texts written and not sent, kept in this device with their project, account and window (#827, D-275): back in
 * their fields once the project is opened again. Storage: local/unsent.ts. What can't be stored is asked about as before
 * (closing.ts).
 */
import type { SceneBreakdown } from './breakdown';
import type { ChatView } from './chatview';
import { unsentNames } from './closing';
import { onDraftChanged } from './draftsignal';
import type { Draft, Drafts, UnsentSlot, UnsentStore } from './local/unsent';
import { clearDrafts, draftTexts, putDraft } from './thread';
import type { WorkView } from './workview';

/** A text whose card, note or scene is in the project no more: offered to be copied or made a new note. */
export interface GoneText {
  field: string;
  text: string;
}

export interface UnsentHost {
  store: UnsentStore;
  /** Where the open project is; null = nowhere it could be opened from again (the sample), undefined = just changing. */
  place(): string | null | undefined;
  /** The file of the shared project open. */
  file(): string | null;
  /** The shared project open is the user's own, not a collaborator's. */
  own(): boolean;
  account(): string | null;
  /** The card, note (`beat:<id>`, `note:<id>`) or scene is in the project. */
  there(kind: 'comment' | 'item', id: string): boolean;
  /** A comment to it counts: it is there, or a collaborator deleted it (what the user deleted is given up with it). */
  counts(key: string): boolean;
  /** A shared version of the project may still bring what is missing. */
  waits(): boolean;
  views: { chat(): ChatView | undefined; work(): WorkView | undefined; breakdown(): SceneBreakdown };
  offer(g: GoneText): void;
  unoffer(field: string): void;
  /** Texts of another window whose fields are taken wait on. */
  waiting(names: string[]): void;
  /** The account's texts left the fields with it; `kept` = they are on the device. */
  putAway(kept: boolean): void;
  /** (Tests.) */
  times?: { again: readonly number[]; offer: number };
}

/** A window loaded again or just closing lets its record go only after a moment. */
const AGAIN = [300, 1500, 5000] as const;
/** The shared version is given this long to bring a missing card or note. */
const OFFER_MS = 10_000;
/** A project saved nowhere: opened again only from its window's backup, gone when another project takes its place. */
const NOWHERE = 'mem:';
const SHARED = 'shared:';

const kindOf = (field: string): 'comment' | 'item' | null => (field.startsWith('comment:') ? 'comment' : field.startsWith('item:') ? 'item' : null);
/** Two texts of one field, none lost. */
const joined = (a: string | undefined, b: string) => (a === undefined || a === b ? b : `${a}\n\n${b}`);
const idOf = (field: string) => field.slice(field.indexOf(':') + 1);

/** What the fields hold, as the question names it. */
const namesOf = (fields: string[]) =>
  unsentNames({ comment: fields.some((f) => kindOf(f) === 'comment'), message: fields.includes('chat'), item: fields.some((f) => kindOf(f) === 'item'), task: fields.includes('task'), forms: [] });

export class UnsentKeeper {
  private slot: UnsentSlot | null = null;
  /** The project shown is at its place (not being replaced). */
  private open = false;
  /** The account the fields belong to. */
  private who: string | null = null;
  private kept = false;
  private own = false;
  /** The waiting texts told of (once per opening of the project). */
  private toldWaiting = '';
  private homeless = new Map<string, Draft>();
  private offered = new Set<string>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  /** An item is written to a scene just gone: looked at again in a moment (it may be taken back). */
  private sceneless = false;

  constructor(private h: UnsentHost) {
    onDraftChanged(() => this.write());
  }

  private later(fn: () => void, ms: number) {
    const t = setTimeout(() => (this.timers.delete(t), fn()), ms);
    this.timers.add(t);
  }

  /** Everything written now. What is being written to an item that has a text kept aside too: both of them. */
  private all(): Drafts {
    const { chat, work, breakdown } = this.h.views;
    const out: Drafts = Object.fromEntries(this.homeless);
    const add = (f: string, d: Draft) => (out[f] = { ...d, t: joined(out[f]?.t, d.t) });
    for (const [key, t] of draftTexts((k) => this.h.counts(k))) add(`comment:${key}`, { t });
    const message = chat()?.draft;
    if (message) out.chat = message;
    const task = work()?.draft;
    if (task) out.task = { t: task };
    for (const [scene, d] of breakdown().drafts()) add(`item:${scene}`, d);
    return out;
  }

  private write() {
    if (this.slot) this.kept = this.slot.save(this.all());
  }

  /** All that is written is on the device. `leaving` = another project takes the place of this one in the window. */
  safe(leaving = false): boolean {
    this.write(); // (there may be room again)
    return !!this.slot && this.kept && !(leaving && this.slot.project.startsWith(NOWHERE));
  }

  /** A text whose item is no more is written (named with the comments). */
  get hasHomeless(): boolean {
    return this.homeless.size > 0;
  }

  /** Before another project is loaded or this one is closed: its texts are its own from now on. */
  leave(replaced = false) {
    this.open = false;
    this.write();
    if (replaced && this.slot?.project.startsWith(NOWHERE)) this.h.store.drop(this.slot.project); // (the user was asked)
    this.unbind();
  }
  private unbind() {
    this.slot?.leave();
    this.slot = null;
    this.kept = false;
    for (const f of this.homeless.keys()) this.h.unoffer(f);
    this.homeless.clear();
    this.offered.clear();
    this.sceneless = false;
    this.toldWaiting = '';
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /** The project is shown and at its place (also the same one loaded again: its messages went). */
  loaded() {
    this.open = true;
    if (!this.slot) this.who = this.h.account();
    this.offered.clear();
    const { slot } = this;
    this.check();
    if (slot && this.slot === slot) this.take(); // opened again: what waited for a free field
    this.offer();
  }

  /** The project's place or content may have changed. */
  check() {
    if (!this.open) return;
    const p = this.h.place();
    if (p === undefined) return;
    if (this.who !== this.h.account()) this.accountChanged(); // (the one supposed at start is not signed in)
    if (p !== null && !this.slot) this.bind(p);
    else if (p !== null && this.slot!.project !== p) {
      const from = this.slot!.project;
      this.slot!.project = p;
      const [had, has] = [from, p].map((x) => x.startsWith(SHARED));
      // Saved for the first time, sharing began or ended: what waits for the project goes along. Not „Uložit jako“
      // (another file), nor a collaborator's project left: that one goes on without this window.
      if (from.startsWith(NOWHERE) || (had !== has && !p.startsWith(NOWHERE) && (has || this.own))) this.h.store.move(from, p);
      // Known only now: the backup's own id, a shared project joined.
      if (from.startsWith(NOWHERE) && (has || p.startsWith(NOWHERE))) this.take();
    }
    this.own = this.h.own();
    if (this.slot) this.slot.file = this.h.file();
    for (const [f, d] of this.homeless) {
      const kind = kindOf(f)!;
      if (!this.h.there(kind, idOf(f)) || !this.put(f, d)) continue; // brought back
      this.homeless.delete(f);
      this.offered.delete(f);
      this.h.unoffer(f);
    }
    if (!this.sceneless && this.lostItems().length) {
      this.sceneless = true;
      this.later(() => this.takeItems(), this.h.times?.offer ?? OFFER_MS);
    }
    this.write();
  }

  /** Items written to scenes that are in the script no more. */
  private lostItems() {
    return this.h.views.breakdown().drafts().filter(([scene]) => !this.h.there('item', scene));
  }
  private takeItems() {
    this.sceneless = false;
    for (const [scene, d] of this.lostItems()) {
      if (this.h.views.breakdown().writingTo(scene)) continue; // once its field is left
      const f = `item:${scene}`;
      this.homeless.set(f, { ...d, t: joined(this.homeless.get(f)?.t, d.t) });
      this.offered.delete(f);
      this.h.views.breakdown().dropDraft(scene);
    }
    this.offerNow(); // (looks again for those still written)
  }

  private bind(place: string) {
    this.slot = this.h.store.slot(place, (this.who = this.h.account()));
    this.slot.file = this.h.file();
    this.write();
    this.take();
  }

  private take(again: readonly number[] = this.h.times?.again ?? AGAIN) {
    const slot = this.slot!;
    const still = () => this.slot === slot;
    const give = (d: Drafts) => Object.entries(d).flatMap(([f, x]) => (this.place(f, x) ? [f] : []));
    void this.h.store.take(slot, still, give, () => this.all()).then(({ held, left }) => {
      if (!still()) return;
      this.write();
      this.offer();
      if (held && again.length) this.later(() => still() && this.take(again.slice(1)), again[0]);
      const names = namesOf(left);
      const now = names.join();
      if (names.length && now !== this.toldWaiting) this.h.waiting(names);
      this.toldWaiting = now;
    });
  }

  /** A text from the device to its field; its item gone: kept aside. False = there is another text. */
  private place(field: string, d: Draft): boolean {
    const kind = kindOf(field);
    if (!kind || this.h.there(kind, idOf(field))) return this.put(field, d);
    const had = this.homeless.get(field);
    if (!had) this.homeless.set(field, d);
    return !had || had.t === d.t;
  }
  private put(field: string, d: Draft): boolean {
    const { chat, work, breakdown } = this.h.views;
    if (field === 'chat') return !!chat()?.putDraft(d);
    if (field === 'task') return !!work()?.putDraft(d.t);
    if (kindOf(field) === 'comment') return putDraft(idOf(field), d.t);
    return kindOf(field) === 'item' && breakdown().putDraft(idOf(field), d);
  }

  /** Comments whose card or note a collaborator deleted (thread.ts `goneDrafts`): never lost, never into the project. */
  gone(list: { key: string; text: string }[]) {
    if (!list.length) return;
    for (const { key, text } of list) {
      const f = `comment:${key}`;
      this.homeless.set(f, { t: joined(this.homeless.get(f)?.t, text) });
      this.offered.delete(f);
    }
    this.write();
    this.offerNow();
  }

  private offer() {
    if (!this.homeless.size) return;
    if (this.h.waits()) this.later(() => this.offerNow(), this.h.times?.offer ?? OFFER_MS);
    else this.offerNow();
  }
  private offerNow() {
    this.check();
    for (const [field, d] of this.homeless) {
      if (this.offered.has(field)) continue;
      this.offered.add(field);
      this.h.offer({ field, text: d.t });
    }
  }

  /** Made a new note, or thrown away by the user. */
  settled(field: string) {
    this.homeless.delete(field);
    this.offered.delete(field);
    this.write();
  }

  /** The project's file was moved (renamed): what waits for it goes along. */
  moved(from: string, to: string) {
    this.h.store.move(from, to);
    this.check();
  }
  /** Sharing of the user's own project ended here; without a file what waits goes along too. */
  unshared(from: string) {
    const to = this.h.place();
    if (this.open && to) this.h.store.move(from, to);
    this.check();
  }
  sweep() {
    this.h.store.sweep();
  }

  /** Another account (or none): the texts stay with the one that wrote them; those written signed out go on with who signs in. */
  accountChanged() {
    const { slot, who } = this;
    const to = this.h.account();
    if (!this.open || who === to) return;
    this.who = to;
    if (who === null) {
      if (!slot) return;
      slot.owner = to;
      this.write();
      return this.take();
    }
    this.write();
    const { kept } = this;
    const had = Object.keys(this.all()).length > 0;
    this.unbind();
    clearDrafts();
    this.h.views.chat()?.reset();
    this.h.views.work()?.projectChanged(false);
    this.h.views.breakdown().projectChanged(false);
    this.h.views.breakdown().refresh();
    if (slot) this.bind(slot.project);
    if (had) this.h.putAway(kept);
  }
}
