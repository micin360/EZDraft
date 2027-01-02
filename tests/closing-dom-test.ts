// The desktop window's closing (#758, D-256): whatever is written and not sent, added or confirmed is asked about once,
// before anything is left or closed; „Zrušit“ leaves the user where they were. The real rule and closing (src/closing.ts)
// over the real views: a ScriptNote, a comment, a chat message, a task, an item of the breakdown, a citation, a question
// for a text. The page loaded again asks by the same rule.
import { settle } from './dom-setup';
import { readFileSync } from 'node:fs';
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
const { Agreed, guardReload, lossQuestion, lossText, maySwitch, placedBefore, projectReplaced, switchQuestion, unsavedQuestion, unsentNames, watchForms, WindowClosing } = await import('../src/closing');
const { installLastWords } = await import('../src/lastwords');
const { ChatApp } = await import('../src/chatapp');
const { WorkApp } = await import('../src/workapp');
const { ScriptNotes } = await import('../src/scriptnotes');
const { SceneBreakdown } = await import('../src/breakdown');
const { BeatBoard } = await import('../src/beatboard');
const { newBeat } = await import('../src/story');
const { clearDrafts, renderThread, unsentDraft } = await import('../src/thread');
const { promptText } = await import('../src/promptdialog');
const { pickSource } = await import('../src/citeview');
const { setAuthor } = await import('../src/identity');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- the app around the closing
setAuthor('Anna');
document.body.innerHTML = '<button id="btn-chat"></button><span id="chat-count" hidden></span><button id="btn-notify"></button><span id="notify-count" hidden></span><div id="paper"></div><div id="notes"></div><div id="bd"></div><div id="thread"></div><textarea id="other"></textarea>';
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const film = () => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Petr čeká.' },
  ]);
  p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: '', text: 'Kdo je Petr?', author: 'Anna', created: '', draft: '', resolved: false, replies: [] });
  newBeat(p.beatBoard, 'lane1', 1, { title: 'Karta' }).id = 'k1';
  return p;
};
let project = film();
const nothing = () => undefined;
const chat = new ChatApp({ project: () => project, readOnly: () => null, user: () => null, guest: () => false, peers: () => [], changed() {}, recordSide() {}, notice() {}, prompt: async () => null, ids: () => ({ pid: 'film12345', share: null, loc: 'local:C:/film' }), openNote() {}, openCard() {}, openTasks() {}, startSprint() {}, numbers: () => ({ pages: 1, scenes: 1, words: 10 }) });
const work = new WorkApp({ project: () => project, scenes: () => [], readOnly: () => null, uid: () => null, peers: () => [], recordSide() {}, undo() {}, redo() {}, changed() {}, notice() {}, prompt: async () => null, locKey: () => 'drive:F1', openScene() {}, openCard() {} });
const editor = new Proxy({ getBlocks: () => project.blocks } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : nothing) });
const notes = new ScriptNotes({ editor: editor as never, paperWrap: $('#paper'), panel: $('#notes'), project: () => project, change() {}, showPanel() {}, count() {} });
const bd = new SceneBreakdown($('#bd'), { project: () => project, scenes: () => getScenes(project.blocks), currentScene: () => 0, step: () => false, openInBible() {}, showPanel() {}, readOnly: () => false, say() {}, modeActive: () => false, toggleMode() {}, tag() {}, exportSheet() {}, prompt: async () => null } as never);
const forms = watchForms(document);
const unsent = () => unsentNames({ comment: unsentDraft(), message: chat.chat.unsent, item: bd.unsent, task: work.view.unsent, forms: forms() });

const log: string[] = [];
let answers: boolean[] = [];
let bible = true;
let saved = true;
let nowhere = false;
let signingOut = false;
/** A save to a new place under way; what is still to be done after a round. */
let placing: Promise<boolean> | null = null;
let busy: boolean[] = [];
let backupFails = false;
/** A colleague's project: its last edits on their way into the device's queue. */
let queue: Promise<string | null> | null = null;
/** What happens while a question is open. */
let during: () => unknown = nothing;
const closing = new WindowClosing({
  signingOut: () => signingOut,
  unsent,
  ask: async (m, labels) => {
    log.push(m, ...(labels ? [Object.values(labels).join('/')] : []));
    await during();
    return answers.shift() ?? false;
  },
  leaveBible: async () => (log.push('bible'), bible),
  // (as main.ts does)
  finish: () => {
    log.push('finish');
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  },
  placed: async () => (await placing) ?? true,
  save: async () => (log.push('save'), saved),
  unsaved: () => queue ?? unsavedQuestion({ dirty: () => nowhere, shared: async () => null, backup: async () => true }),
  busy: () => busy.shift() ?? false,
  backup: async () => {
    log.push('backup');
    if (backupFails) throw new Error('test');
  },
  closing: async () => void log.push('closing'),
  refused: () => void log.push('refused'),
}, { cover: 15, ask: 60 });
/** The cross: [closed, what happened]. */
const cross = async (...a: boolean[]): Promise<[boolean, string[]]> => {
  log.length = 0;
  answers = a;
  let kept = false;
  await closing.request({ preventDefault: () => (kept = true) });
  return [!kept, [...log]];
};
const CLOSED = ['bible', 'finish', 'save', 'backup', 'closing'];
const LABELS = 'Zavřít a zahodit/Zrušit';

const write = (f: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  f.focus();
  f.value = v;
  f.setSelectionRange?.(2, 2);
  f.dispatchEvent(new Event('input', { bubbles: true }));
};
const shut = async (d: HTMLDialogElement) => {
  if (d.open) d.close();
  await settle();
};
type Field = HTMLInputElement | HTMLTextAreaElement;
const openNote = (note: unknown = null) => {
  (notes as unknown as { openNoteDialog(n: unknown, a: unknown): void }).openNoteDialog(note, { blockId: 'a1', start: 0, end: 4, quote: 'Petr' });
  return $<HTMLTextAreaElement>('dialog.sn-dialog[open] textarea');
};
const openPrompt = () => {
  void promptText('Přejmenovat postavu', 'Jméno', 'Petr', 'Přejmenovat');
  return $<HTMLInputElement>('dialog.prompt-dialog[open] input');
};
const kinds: [string, string, () => Field | Promise<Field>, (f: Field) => unknown][] = [
  ['a ScriptNote', 'okno „Nová ScriptNote“', () => openNote(), (f) => shut(f.closest('dialog')!)],
  [
    'a comment',
    'neodeslaný komentář',
    () => {
      renderThread($('#thread'), { comments: [], onChange() {}, draftKey: 'note:n1' });
      return $<HTMLTextAreaElement>('#thread .thread-input');
    },
    (f) => (write(f, ''), clearDrafts()),
  ],
  [
    'a chat message',
    'neodeslaná zpráva v chatu',
    () => {
      chat.chat.open();
      return $<HTMLTextAreaElement>('.chat-input');
    },
    (f) => write(f, ''),
  ],
  [
    'a task',
    'nepřidaný úkol v okně Úkoly a stavy',
    () => {
      work.view.open('tasks');
      return [...work.view.dlg.querySelectorAll<HTMLInputElement>('input')].find((x) => x.dataset.key === 'new-task' || x.closest('[data-key="new-task"]'))!;
    },
    (f) => (write(f, ''), shut(work.view.dlg)),
  ],
  [
    'an item of the breakdown',
    'nepřidaná položka v rozpisu scény',
    () => {
      bd.open(true);
      return [...$('#bd').querySelectorAll<HTMLInputElement>('input')].find((x) => /Přidat položku/.test(x.placeholder))!;
    },
    (f) => write(f, ''),
  ],
  [
    'a citation',
    'okno „Vložit citaci“',
    () => {
      pickSource(project, {}, nothing);
      return $<HTMLInputElement>('dialog.cite-dialog .rs-field input');
    },
    (f) => shut(f.closest('dialog')!),
  ],
  ['a question for a text', 'okno „Přejmenovat postavu“', openPrompt, (f) => shut(f.closest('dialog')!)],
];

eq('nothing written: closed without a question', await cross(), [true, CLOSED]);
for (const [name, said, open, end] of kinds) {
  const f = await open();
  eq(`${name}, empty or as it was: no question`, [!!f, await cross()], [true, [true, CLOSED]]);
  write(f, 'Rozepsané');
  f.setSelectionRange?.(3, 3);
  eq(`${name}: asked before anything is left, „Zrušit“ keeps the window`, await cross(false), [false, [lossQuestion([said]), LABELS, 'refused']]);
  eq('… the text, the focus and the caret stay', [f.isConnected, f.value, document.activeElement === f, f.selectionStart], [true, 'Rozepsané', true, 3]);
  eq('… agreed: closed, asked once', await cross(true), [true, [lossQuestion([said]), LABELS, ...CLOSED]]);
  write(f, '   ');
  eq('… only spaces: no question', await cross(), [true, CLOSED]);
  await end(f);
  eq('… given up: no question', unsent(), []);
}

// ---- unchanged, two at once
{
  const f = openPrompt();
  write(f, 'Petra');
  write(f, 'Petr');
  eq('a text written back as it was: no question', unsent(), []);
  await shut(f.closest('dialog')!);
  (document.activeElement as HTMLElement | null)?.blur();
  const note = openNote({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: '', text: 'Stará', author: 'Anna', created: '', draft: '', resolved: false, replies: [] });
  eq('a note open for a change, not changed', unsent(), []);
  write(note, 'Stará a nová');
  eq('… changed', unsent(), ['okno „Upravit ScriptNote“']);
  await shut(note.closest('dialog')!);
  note.blur();
  const again = openNote();
  eq('… the same dialog opened again starts anew', unsent(), []);
  write(again, 'Stará');
  eq('… also with the words of the note before', unsent(), ['okno „Nová ScriptNote“']);
  write(again, 'Poznámka');
  chat.chat.open();
  write($<HTMLTextAreaElement>('.chat-input'), 'Zpráva');
  const both = lossQuestion(['okno „Nová ScriptNote“', 'neodeslaná zpráva v chatu']);
  eq('two texts: one question about both', [await cross(false), await cross(true)], [[false, [both, LABELS, 'refused']], [true, [both, LABELS, ...CLOSED]]]);
  eq('… it says what and that it is lost', both, 'Zavřením okna se ztratí rozepsaný text:\n• okno „Nová ScriptNote“\n• neodeslaná zpráva v chatu\n\nOpravdu chcete okno zavřít?');

  eq('… signing out with a colleague’s project says it likewise', lossText(['neodeslaný komentář'], 'Rozepsaný text se ztratí'), 'Rozepsaný text se ztratí:\n• neodeslaný komentář');
  // Left and entered again: what is written is not taken for what was there
  again.blur();
  again.focus();
  eq('the field left and entered again: still asked about', unsent().length, 2);

  // The tags are saved as they are written
  await shut(again.closest('dialog')!);
  (notes as unknown as { openTagManager(): void }).openTagManager();
  const tag = $<HTMLInputElement>('dialog.sn-dialog[open] .sn-tag-row input[type=text]');
  write(tag, 'Jiný štítek');
  eq('the name of a tag is in the project already: not asked about', unsent(), ['neodeslaná zpráva v chatu']);
  await shut(tag.closest('dialog')!);
  openNote();
  write(again, 'Poznámka');

  // The Bible asks by itself; it or a later question refused: what is written is still there
  bible = false;
  eq('the Bible’s own question after it, refused: nothing is finished', await cross(true), [false, [both, LABELS, 'bible', 'refused']]);
  bible = true;
  nowhere = true;
  again.focus();
  eq('a project saved nowhere, refused', await cross(true, false), [false, [both, LABELS, 'bible', 'finish', 'save', 'Projekt není uložený. Opravdu chcete okno zavřít?', 'refused']]);
  eq('… the user is back in the dialog with the text', [document.activeElement === again, again.value, unsent().length], [true, 'Poznámka', 2]);
  nowhere = false;
  saved = false;
  eq('a save that failed, refused', await cross(true, false), [false, [both, LABELS, 'bible', 'finish', 'save', 'Poslední změny se nepodařilo uložit. Přesto zavřít?', 'refused']]);
  saved = true;

  // The cross again while asked: one question
  let second: unknown = null;
  during = async () => {
    during = nothing;
    let kept = false;
    await closing.request({ preventDefault: () => (kept = true) });
    second = kept;
  };
  eq('the cross again while asked: one question, the first decides', [await cross(true), second], [[true, [both, LABELS, ...CLOSED]], true]);
  signingOut = true;
  eq('signing out: not closed, nothing asked', await cross(), [false, ['refused']]);
  signingOut = false;

  // The page loaded again
  const win = new EventTarget() as unknown as Window;
  const state = { going: false };
  guardReload(win, state, () => unsent().length > 0);
  const reload = () => {
    const e = new Event('beforeunload', { cancelable: true });
    win.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const asks = [reload()];
  state.going = true;
  asks.push(reload());
  state.going = false;
  // The web: the same rule
  const web = new EventTarget() as unknown as Window;
  installLastWords(web, document, { script: $('#paper'), settle() {}, finishForms() {}, atRisk: () => false, backup: () => true, save() {}, unsaved: () => unsent().length > 0 });
  const tab = () => {
    const e = new Event('beforeunload', { cancelable: true });
    web.dispatchEvent(e);
    return e.defaultPrevented;
  };
  asks.push(tab());
  await shut(again.closest('dialog')!);
  asks.push(reload());
  write($<HTMLTextAreaElement>('.chat-input'), '');
  asks.push(reload(), tab());
  eq('loaded again: asked while something is written, not after the closing was agreed; the web alike', asks, [true, false, true, true, false, false]);
  eq('closed: the page going away asks nothing more', [(await cross())[0], closing.going, (nowhere = true, (await cross(false))[0]), closing.going], [true, true, false, false]);
  nowhere = false;
}

// ---- a save under way (#765): waited for, never without a way out
{
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const FAILED = 'Uložení souboru nebo přejmenování projektu se nezdařilo. Přesto okno zavřít?';
  const UNSAVED = 'Projekt není uložený. Opravdu chcete okno zavřít?';
  const open = () => [...document.querySelectorAll('dialog')].filter((d) => d.open).map((d) => d.getAttribute('aria-label'));
  const press = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog.choose-dialog button')].find((b) => b.textContent === label)!.click();
  const until = async (label: string) => {
    for (let i = 0; i < 200 && !open().includes(label); i++) await wait(5);
    return open().includes(label);
  };
  const ASKED = 'Projekt se ještě ukládá';
  const hold = () => {
    let end!: (ok: boolean) => void;
    placing = new Promise((r) => (end = r));
    return (ok = true) => {
      placing = null;
      end(ok);
    };
  };
  let end = hold();
  let done = cross();
  await wait(5);
  const early = open();
  const covered = await until('Ukládám projekt…');
  end();
  eq('a new file being made: covered after a moment, closed once it is there, nothing asked', [early, covered, await done, open()], [[], true, [true, CLOSED], []]);
  end = hold();
  done = cross();
  const asked = await until(ASKED);
  end();
  eq('… it takes long: asked; ends meanwhile: the question goes away, closed', [asked, await done, open()], [true, [true, CLOSED], []]);
  end = hold();
  done = cross();
  await until(ASKED);
  press('Čekat dál');
  await wait(5);
  const gone = open().includes(ASKED);
  const again = await until(ASKED);
  press('Nechat okno otevřené');
  eq('… „Čekat dál“: asked again later; „Nechat okno otevřené“: stays, nothing covers it', [gone, again, await done, open()], [false, true, [false, ['bible', 'finish', 'refused']], []]);
  nowhere = true;
  done = cross();
  await until(ASKED);
  press('Zavřít bez čekání');
  eq('… „Zavřít bez čekání“: closed, nothing more asked, the backup written', [await done, open()], [[true, ['bible', 'finish', 'backup', 'closing']], []]);
  end();
  // A colleague's project (#787): its last edits go into the device's queue first
  nowhere = false;
  const queued = () => {
    let to!: (q: string | null) => void;
    queue = new Promise((r) => (to = r));
    return to;
  };
  await wait(10); // (the save given up above ends)
  let stored = queued();
  done = cross();
  const hidden = await until('Ukládám projekt…');
  stored(null);
  eq('a colleague’s project: the queue being written is waited for under the cover, nothing asked', [hidden, await done, open()], [true, [true, CLOSED], []]);
  stored = queued();
  done = cross();
  const long = await until(ASKED);
  press('Zavřít bez čekání');
  eq('… it takes long: asked; closed without waiting asks nothing more', [long, await done, open()], [true, [true, ['bible', 'finish', 'save', 'backup', 'closing']], []]);
  queue = Promise.resolve('Ztratí se to');
  eq('… it could not be: its question decides', [await cross(false), await cross(true)], [[false, ['bible', 'finish', 'save', 'Ztratí se to', 'refused']], [true, ['bible', 'finish', 'save', 'Ztratí se to', 'backup', 'closing']]]);
  queue = null;
  nowhere = true;
  // The cross again while covered: asked at once
  const slow = new WindowClosing({ signingOut: () => false, unsent: () => [], ask: async () => false, leaveBible: async () => true, finish() {}, placed: () => new Promise(() => undefined), save: async () => true, unsaved: async () => null, busy: () => false, backup: async () => undefined, closing: async () => undefined, refused() {} }, { cover: 10, ask: 60_000 });
  const first = slow.request({ preventDefault() {} });
  await wait(4);
  await slow.request({ preventDefault() {} }); // (a double click: nothing is asked at once)
  await until('Ukládám projekt…');
  const before = open().includes(ASKED);
  let kept = false;
  await slow.request({ preventDefault: () => (kept = true) });
  const now = await until(ASKED);
  press('Nechat okno otevřené');
  await first;
  eq('the cross again while covered: asked at once', [before, kept, now, slow.going, open()], [false, true, true, false, []]);
  // It failed
  const failing = async (...a: boolean[]) => {
    end = hold();
    done = cross(...a);
    await wait(5);
    end(false);
    return done;
  };
  eq('it failed, refused: stays', await failing(false), [false, ['bible', 'finish', 'save', FAILED, 'refused']]);
  eq('it failed, agreed: one question also for a project saved nowhere', await failing(true), [true, ['bible', 'finish', 'save', FAILED, 'backup', 'closing']]);
  eq('a project saved nowhere: its question as before', await cross(true), [true, ['bible', 'finish', 'save', UNSAVED, 'backup', 'closing']]);
  nowhere = false;
  // Changed or begun meanwhile: once more
  busy = [true];
  eq('changed while closing: saved once more', await cross(), [true, ['bible', 'finish', 'save', 'backup', 'save', 'backup', 'closing']]);
  busy = [true, true, true, true, true];
  const MORE = 'V projektu pořád přibývají změny a poslední z nich nemusí být uložené. Přesto okno zavřít?';
  const [shut3, log3] = await cross(false);
  eq('… never without an end: after three rounds asked', [shut3, log3.filter((x) => x === 'save').length, log3.slice(-2)], [false, 3, [MORE, 'refused']]);
  busy = [];
  backupFails = true;
  eq('a backup that fails never keeps the window open', await cross(), [true, CLOSED]);
  backupFails = false;
  // Asked: nothing says „saving“ under the question; refused: the user goes on where they were
  const field = $<HTMLTextAreaElement>('#other');
  field.focus();
  nowhere = true;
  let under: unknown[] = [];
  end = hold();
  during = async () => {
    during = nothing;
    await wait(40);
    under = open();
  };
  done = cross(false);
  const was = await until('Ukládám projekt…');
  end();
  eq('a question after the wait: no cover under it, then back where they were', [was, (await done)[0], under, open(), document.activeElement === field], [true, false, [], [], true]);
  nowhere = false;

  // Signing out
  const store = (p: Promise<boolean> | null) => ({ placing: !!p, placed: () => p ?? Promise.resolve(true) });
  const T = { cover: 10, ask: 40 };
  const later = (ok: boolean) => wait(20).then(() => ok);
  eq('signing out: nothing under way, then one that ends', [await placedBefore(store(null), undefined, T), await placedBefore(store(later(true)), undefined, T), open()], [true, true, []]);
  const out: unknown[] = [];
  for (const [w, dialog, label] of [[() => new Promise<boolean>(() => undefined), ASKED, 'Neodhlašovat'], [() => new Promise<boolean>(() => undefined), ASKED, 'Odhlásit bez čekání'], [() => later(false), 'Odhlásit se?', 'Zrušit'], [() => later(false), 'Odhlásit se?', 'Odhlásit se']] as const) {
    const p = placedBefore(store(w()), undefined, T);
    const said = await until(dialog);
    press(label);
    out.push([said, await p]);
  }
  // The account ended meanwhile (signed out elsewhere): the question goes, nobody is signed out here
  const account = new AbortController();
  const ended = placedBefore(store(new Promise<boolean>(() => undefined)), account.signal, T);
  const there = await until(ASKED);
  account.abort();
  eq('… the account ended meanwhile', [there, await ended, open()], [true, false, []]);
  eq('… it takes long or fails: the user decides', [out, open()], [[[true, false], [true, true], [true, false], [true, true]], []]);
}

// ---- the order of the events a browser may send
{
  const d = document.body.appendChild(document.createElement('dialog'));
  d.className = 'prompt-dialog';
  d.setAttribute('aria-label', 'Okno');
  d.setAttribute('open', '');
  const f = d.appendChild(document.createElement('input'));
  const send = (type: string, value = f.value) => {
    f.value = value;
    (type === 'close' ? d : f).dispatchEvent(new Event(type, { bubbles: type !== 'close' }));
    return forms();
  };
  // The dialog's last closing told only after the field was entered: what is written now is never its beginning
  eq('written, then entered again without a known beginning: asked about', [send('input', 'text'), send('focusin')], [['Okno'], ['Okno']]);
  send('close');
  eq('opened again: compared with what is in it now', [send('focusin', 'Petr'), send('input', 'Petra'), send('close'), send('focusin', ''), send('input', 'Petr')], [[], ['Okno'], [], [], ['Okno']]);
  d.remove();
}

// ---- another project is opened (#761)
{
  const steps = (...ok: boolean[]) => ['bible', 'discard', 'leave'].map((s, i) => async () => (log.push(s), (document.activeElement as HTMLElement | null)?.blur(), ok[i] ?? true));
  const SWITCH = 'Otevřít a zahodit/Zrušit';
  /** The opening of a project: [goes on, what happened]. */
  const opening = async (same: boolean, answer: boolean[], then = steps()): Promise<[boolean, string[]]> => {
    log.length = 0;
    answers = answer;
    const ok = await maySwitch(
      {
        unsent,
        ask: async (m, labels) => {
          log.push(m, Object.values(labels!).join('/'));
          (document.activeElement as HTMLElement | null)?.blur(); // (the system's message takes the focus)
          return answers.shift() ?? false;
        },
      },
      same,
      then,
    );
    return [ok, [...log]];
  };
  {
    // #767: the author's name asked for at the first message, the same project loaded again meanwhile, read-only
    const c = chat as unknown as { host: { readOnly(): string | null; notice(t: string): void }; ensureMe(): Promise<unknown>; send(t: string, q: null): Promise<boolean> };
    const [ro, notice, me] = [c.host.readOnly, c.host.notice, c.ensureMe];
    const said: string[] = [];
    c.host.notice = (t) => void said.push(t);
    c.ensureMe = async () => ((project = film()), (c.host.readOnly = () => 'Jen pro čtení.'), { name: 'Já' });
    const sent = await c.send('Ahoj', null);
    eq('#767 chat: read-only once the name is known – nothing written, said', [sent, said, JSON.stringify(project).includes('Ahoj')], [false, ['Jen pro čtení.'], false]);
    [c.host.readOnly, c.host.notice, c.ensureMe] = [ro, notice, me];
  }
  const loaded = async (same: boolean) => {
    project = film(); // (the same content: a new object, as every load makes)
    projectReplaced(same, { clearDrafts, forms, views: [chat, bd, work.view, null] });
    chat.chat.refresh();
    bd.refresh();
    work.view.refresh();
    notes.refresh();
    await settle();
  };
  const ALL = ['bible', 'discard', 'leave'];
  eq('nothing written: another project opens without a question', await opening(false, []), [true, ALL]);
  for (const [name, said, open, end] of kinds) {
    const f = await open();
    write(f, 'Rozepsané');
    f.setSelectionRange?.(3, 3);
    const q = switchQuestion([said]);
    eq(`${name}, another project: asked before anything else; „Zrušit“ keeps the project`, await opening(false, [false]), [false, [q, SWITCH]]);
    eq('… the text, the focus and the caret stay', [f.isConnected, f.value, document.activeElement === f, f.selectionStart], [true, 'Rozepsané', true, 3]);
    eq('… the same project loaded again: nothing asked', await opening(true, []), [true, ALL]);
    f.focus();
    await loaded(true);
    eq('… and what is written stays', unsent(), [said]);
    eq('… agreed, but the Bible kept the project: the text stays', [await opening(false, [true], steps(false)), unsent()], [[false, [q, SWITCH, 'bible']], [said]]);
    eq('… agreed: one question, then the rest', await opening(false, [true]), [true, [q, SWITCH, ...ALL]]);
    await loaded(false);
    eq('… the text went with its project', unsent(), []);
    if (/breakdown/.test(name)) eq('… also from its field, which writes into the next project now', (() => {
      const now = $<HTMLInputElement>('#bd .bd-add input');
      const was = now.value;
      write(now, 'Jiná');
      const seen = [was, now === f, unsent()];
      write(now, '');
      return seen;
    })(), ['', false, [said]]);
    eq('… the next project opens without a question', await opening(false, []), [true, ALL]);
    await end(f.isConnected ? f : await open());
    await settle();
  }
  eq('the question says what is lost and by what', switchQuestion(['neodeslaný komentář', 'nepřidaný úkol v okně Úkoly a stavy']), 'Otevřením jiného projektu se ztratí rozepsaný text:\n• neodeslaný komentář\n• nepřidaný úkol v okně Úkoly a stavy\n\nOpravdu chcete jiný projekt otevřít?');
  // Written in one project, never brought back in a third one
  bd.open(true);
  write([...$('#bd').querySelectorAll<HTMLInputElement>('input')].find((x) => /Přidat položku/.test(x.placeholder))!, 'Lampa');
  await loaded(false);
  await loaded(true);
  eq('what went with a project does not come back when the next one is loaded again', unsent(), []);
  // The task being written: shown again in its field after the same project was loaded, gone with another one
  work.view.open('tasks');
  const task = () => [...work.view.dlg.querySelectorAll<HTMLInputElement>('input')].find((x) => x.dataset.key === 'new-task' || x.closest('[data-key="new-task"]'))!;
  write(task(), 'Zavolat');
  await loaded(true);
  const kept = task().value;
  await loaded(false);
  eq('the field of a new task: kept, then emptied', [kept, task().value, work.view.dlg.open], ['Zavolat', '', true]);
  write(task(), 'Zavolat zítra');
  await shut(work.view.dlg);
  eq('a new task in the closed dialog: still asked about (#819)', [unsent(), await cross(false)], [['nepřidaný úkol v okně Úkoly a stavy'], [false, [lossQuestion(['nepřidaný úkol v okně Úkoly a stavy']), LABELS, 'refused']]]);
  work.view.projectChanged(false);
  eq('… not in another project', unsent(), []);

  // Written while a shared project is waited for (after the question, before it is shown)
  {
    chat.chat.open();
    const f = $<HTMLTextAreaElement>('.chat-input');
    const asked: boolean[] = [];
    let yes = true;
    const agreed = new Agreed(document, { unsent, ask: async () => (asked.push(yes), yes) });
    const seen: unknown[] = [];
    const waiting = async (written?: string) => {
      asked.length = 0;
      agreed.start();
      if (!(await maySwitch(agreed.host, false, []))) return 'stays';
      let may = false;
      await agreed.during(async () => {
        if (written !== undefined) write(f, written);
        may = await agreed.mayReplace();
      });
      return [asked.length, may];
    };
    seen.push(await waiting()); // nothing written at all
    seen.push(await waiting('Nová')); // written only while waiting
    seen.push(await waiting()); // agreed, nothing more
    seen.push(await waiting('Nová a delší')); // agreed, then more of the same
    eq('written while the other project is waited for: asked about, what was agreed to is not asked twice', seen, [[0, true], [1, true], [1, true], [2, true]]);
    yes = false;
    asked.length = 0;
    eq('… refused then: not replaced; the answer to an opening does not hold for the next', [await agreed.mayReplace(), asked.length, f.value], [false, 1, 'Nová a delší']);
    yes = true;
    agreed.start();
    await maySwitch(agreed.host, false, []);
    const older = agreed.during(() => new Promise((r) => setTimeout(r, 20)));
    agreed.start();
    await maySwitch(agreed.host, false, []);
    asked.length = 0;
    await older;
    eq('… an older opening ending does not take the newer one’s answer', [await agreed.mayReplace(), asked.length], [true, 0]);
    agreed.start();
    await maySwitch(agreed.host, true, []);
    eq('… the same project was not asked about: nothing was agreed to', [await agreed.mayReplace(), asked.length], [true, 1]);
    write(f, '');
  }
  // The breakdown closed while its project went: opened again, a name is written undisturbed
  bd.open(false);
  await loaded(false);
  bd.open(true);
  const name = $<HTMLInputElement>('#bd .bd-add input');
  write(name, 'Stůl');
  bd.refresh();
  await settle();
  eq('the breakdown opened after another project was loaded is not drawn over the name', [name.isConnected, name.selectionStart], [true, 2]);
  write(name, 'Lampa');
  bd.open(false);
  await loaded(false);
  await loaded(true);
  eq('a name left in the closed breakdown does not come to the next project, also when that one is loaded again', unsent(), []);
  bd.open(true);
  write($<HTMLInputElement>('#bd .bd-add input'), '');

  // The real threads of a note and of a card: written on after the same project was loaded, sent into the one shown now
  notes.open(true);
  [...$('#notes').querySelectorAll<HTMLButtonElement>('[data-id="n1"] button')].find((b) => /Diskuse/.test(b.textContent!))!.click();
  const reply = () => $<HTMLTextAreaElement>('#notes .thread-input');
  write(reply(), 'Odpověď');
  await loaded(true);
  const [text, before] = [reply().value, project.notes[0].replies.length];
  $<HTMLButtonElement>('#notes .thread-send').click();
  eq('a reply to a note: stays, and goes into the project shown now', [text, before, project.notes[0].replies.map((c) => c.text), unsent()], ['Odpověď', 0, ['Odpověď'], []]);
  write(reply(), 'Další');
  await loaded(false);
  eq('… another project: its field is empty', reply().value, '');
  notes.open(false);

  const host = document.body.appendChild(document.createElement('div'));
  const board = new BeatBoard(host, { change() {}, openScene() {}, exportTeam() {}, toggleSplit() {}, createScene: () => null } as never, document.body.appendChild(document.createElement('div')));
  board.load(project.beatBoard);
  board.setVisible(true);
  await settle();
  const card = () => host.querySelector<HTMLTextAreaElement>('.thread-input');
  (board as unknown as { select(s: unknown): void }).select({ kind: 'beat', id: 'k1' });
  write(card()!, 'Ke kartičce');
  const old = card();
  await loaded(true);
  board.load(project.beatBoard, true);
  eq('a comment to a card: the card stays chosen, the text and the caret too', [card() !== old, card()?.value, document.activeElement === card(), card()?.selectionStart], [true, 'Ke kartičce', true, 2]);
  host.querySelector<HTMLButtonElement>('.thread-send')!.click();
  eq('… sent into the project shown now', project.beatBoard.beats[0].comments.map((c) => c.text), ['Ke kartičce']);
  write(card()!, 'Další');
  await loaded(true);
  project.beatBoard.beats.length = 0;
  board.load(project.beatBoard, true);
  eq('… its card is not there any more: nothing chosen, the text still known (for the conflicts)', [card(), unsent()], [null, ['neodeslaný komentář']]);
  await loaded(false);
  board.load(project.beatBoard);
  eq('… another project: nothing chosen, nothing written', [card(), unsent()], [null, []]);
  (board as unknown as { select(s: unknown): void }).select({ kind: 'beat', id: 'k1' });
  const chosen = !!card();
  await loaded(false);
  board.load(project.beatBoard);
  eq('… also when it has a card of the same id (a branch)', [chosen, project.beatBoard.beats[0]?.id, card()], [true, 'k1', null]);
  host.remove();
}

// main.ts can't run here: it gives the closing and the web the one rule, and leaves fields only in `finish`
{
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const at = main.slice(main.indexOf('new WindowClosing({'));
  eq('main.ts: wired', [at.slice(0, 200).includes('unsent: unsentTexts,'), at.includes('leaveBible: () => bibleView.confirmLeave(),'), at.includes('save: async () => !store.pending || (await store.saveCurrent()) || store.goneUnchanged,'), at.includes('onCloseRequested((e) => closing.request(e))'), /guardReload\(window, closing, \(\) => bibleView\.isDirty\(\) \|\| titleView\.isDirty\(\) \|\| unsentTexts\(\)\.length > 0 \|\| store\.placing\)/.test(at)], [true, true, true, true, true]);
  eq('main.ts: a save to a new place is waited for, the backup knows how it ended (#765)', [at.includes('placed: () => store.placed(),'), at.includes('busy: () => store.placing || store.pending || cloud.guestWaits(state.localEdit, () => !state.dirty || writer.settled),\n    backup: () => writer.settle(),'), main.includes('beforeSignOut: async (signal) => (await placedBefore(store, signal)) && (await mayLoseDrafts(signal)),') && main.includes('during: (run) => store.place(run),') && main.includes('const renameProject = (name: string) => store.place(() => renameNow(name));') && (main.match(/moveVersions\(/g) ?? []).length === 1, main.includes('unsentTexts().length > 0 || store.placing,'), /createDriveProject|claimDir/.test(main)], [true, true, true, true, false]);
  eq('main.ts: a colleague’s project is asked about by where its changes are (#787)', at.includes('unsaved: () => unsavedQuestion({ dirty: () => state.dirty, shared: () => cloud.guestAtClose(state.localEdit), backup: () => writer.settle() }),'), true);
  const fn = (from: string, to = '\n}') => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));
  eq('main.ts: every opening asks by the one rule, what is written first', [
    /agreed\.start\(\);\n  return maySwitch\(agreed\.host, same, \[\n\s*\(\) => bibleView\.confirmLeave\(\),\n[^\n]*mergeFailed\.discard\(\),[\s\S]*?saveAndLeave\(/.test(fn('const beforeSwitch = ', '\n  ]);')),
    main.includes('beforeSwitch: (same) => beforeSwitch(same),'),
    main.includes('load: (p, same) => loadProject(p, same),'),
    /^async function workOnCopy\(\) \{\n  const here = [^\n]*\n  if \(!\(await mayLose\(agreed\.host\)\)\) return;\n/.test(fn('async function workOnCopy')),
    (main.match(/\bcloud\.openCloud\(/g) ?? []).length,
    main.includes('  openShared: (pid) => openShared(pid),\n  mayReplace: () => agreed.mayReplace(),'),
    main.includes('await agreed.during(() => cloud.openCloud(pid, false, false, true));'),
  ], [true, true, true, true, 2, true, true]);
  const load = fn('function loadProject(');
  eq('main.ts: the project is replaced in one place, what is written stays with the same one', [
    (main.match(/state\.project = (?!=)/g) ?? []).length,
    load.indexOf('discussed(state.project)') < load.indexOf('state.project = p;') && load.includes('const had = same ? discussed(state.project) : null;'),
    load.indexOf('state.project = p;') < load.indexOf('projectReplaced(same, { clearDrafts, forms: writtenForms, views: [chatApp, breakdown, workApp?.view] });'),
    load.includes('if (!had) remoteGone.clear();') && load.includes('if (had) followGone(had);'),
  ], [1, true, true, true]);
  eq('main.ts: a colleague’s project closed without a question (signed out elsewhere) says what was lost with it', [
    main.includes("lostTexts = unsentTexts().filter((t) => !cloud.signingOut || !agreedLoss.includes(t));"),
    (main.match(/lostSentence\(\)/g) ?? []).length,
  ], [true, 2]);
  eq('main.ts: signing out asks before the colleague’s project is closed', /mayCloseShared: async \(uid, stored, seen\) => \{[^\n]*\n[^\n]*\n[^\n]*\n    const texts = unsentTexts\(\);\n    if \(texts\.length\) \{[\s\S]{0,500}?if \(lost !== 'close'\) return false;\n      agreedLoss = texts;\n    \}\n    if \(!\(await bibleView\.confirmLeave\(\)\)/.test(main), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
