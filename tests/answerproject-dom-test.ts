// An answer, a typed name or a chosen file holds only for the project the app asked about (#775). In every place that
// waits for one, three things happen while it waits: another project opens (a copy of this one with the same ids, so
// that nothing but the project itself tells them apart) – nothing changes in it, and it is said; the same project is
// loaded again (other objects) – the answer goes on in the version shown now; it becomes read-only – nothing changes.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle, win } from './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const fake = win as unknown as { indexedDB?: IDBFactory; IDBKeyRange?: typeof IDBKeyRange };
Object.assign(globalThis, { indexedDB: globalThis.indexedDB ?? fake.indexedDB, IDBKeyRange: globalThis.IDBKeyRange ?? fake.IDBKeyRange });
const G = globalThis as unknown as Record<string, unknown>;
G.Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
if (typeof G.ResizeObserver === 'undefined')
  G.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
const dlgp = (G.HTMLDialogElement as { prototype: HTMLDialogElement }).prototype;
if (typeof dlgp.showModal !== 'function') dlgp.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const elp = (G.HTMLElement as { prototype: HTMLElement }).prototype;
elp.getAnimations ??= () => [];
const { newProject, normalizeProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { NOW_READONLY, OTHER_PROJECT } = await import('../src/askdelete');
const { anotherProject } = await import('../src/projectturn');
const { ScriptEditor } = await import('../src/editor');
const { newBeat, setCardTypes } = await import('../src/story');
const { newEntity } = await import('../src/bible');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const div = () => document.body.appendChild(document.createElement('div'));

const base = (): Project => {
  const q = newProject([
    { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
    { id: 'a1', type: 'action', text: 'Jana pije kávu.' },
    { id: 's2', type: 'scene', text: 'EXT. ULICE - NOC' },
    { id: 'a2', type: 'action', text: 'Prší.' },
  ]);
  return q;
};
let p: Project = base();
let ro = false;
let said: string[] = [];
const say = (t: string) => void said.push(t);
const change = () => {};
const scenes = () => getScenes(p.blocks);
/** What happens while the app waits (once per place). */
let during: () => void = () => {};
/** The waiting it happens in: the question / the name / the choice, or the fitting of the picture chosen. */
let at: 'answer' | 'fit' = 'answer';
const answered = () => at === 'answer' && during();
const dialogs = window as unknown as { confirm: (m: string) => boolean; alert: (m: string) => void };
dialogs.confirm = () => (answered(), true);
dialogs.alert = (m) => say(m);

// The browser's file dialog, decoding and a canvas.
let file = () => new File([new Uint8Array(10)], 'a.jpg', { type: 'image/jpeg' });
const make = document.createElement.bind(document);
(document as unknown as { createElement: unknown }).createElement = (tag: string, o?: never) => {
  const e = make(tag, o) as HTMLElement;
  if (tag === 'input')
    e.click = () => {
      if ((e as HTMLInputElement).type !== 'file') return void e.dispatchEvent(new Event('click', { bubbles: true }));
      answered();
      Object.defineProperty(e, 'files', { value: [file()] });
      e.dispatchEvent(new Event('change'));
    };
  if (tag === 'canvas') Object.assign(e, { getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,QUJD' });
  return e;
};
G.Image = class {
  naturalWidth = 40;
  naturalHeight = 20;
  onload: () => void = () => {};
  set src(_v: string) {
    setTimeout(() => {
      if (at === 'fit') during();
      this.onload();
    });
  }
};

interface Place {
  act(): unknown;
  /** What the answer changes. */
  state(): unknown;
  /** The views told about the project shown now, as loadProject does. */
  load?(same: boolean, was: Project): void;
  readOnly?(): void;
  /** Where the app says it, besides `say` and an alert. */
  text?(): string | null;
  done?(): void;
}
interface More {
  /** The words when it became read-only (its own ones); null = the place says nothing about it. */
  ro?: string | null;
  at?: 'answer' | 'fit';
}
async function place(name: string, begin: () => Place | Promise<Place>, more: More = {}) {
  for (const how of ['other', 'same', 'ro'] as const) {
    if (how === 'ro' && more.ro === null) continue;
    p = base();
    ro = false;
    said = [];
    at = more.at ?? 'answer';
    during = () => {};
    const x = await begin();
    await settle();
    const was = JSON.stringify(x.state());
    let times = 0;
    said = [];
    during = () => {
      if (times++) return;
      if (how === 'ro') {
        ro = true;
        return x.readOnly?.();
      }
      const old = p;
      p = clone(p);
      if (how === 'other') anotherProject();
      x.load?.(how === 'same', old);
    };
    await x.act();
    for (let i = 0; i < 6; i++) await settle(4);
    const kept = JSON.stringify(x.state()) === was;
    const words = [...said, x.text?.() ?? ''].join('\n');
    if (how === 'other') eq(`${name}: another project meanwhile – nothing changed, said`, [times > 0, kept, words.includes(OTHER_PROJECT), said.filter((s) => s.includes(OTHER_PROJECT)).length < 2], [true, true, true, true]);
    if (how === 'same') eq(`${name}: the same project loaded again – done in it`, [times > 0, kept, words.includes(OTHER_PROJECT)], [true, false, false]);
    if (how === 'ro') eq(`${name}: read-only meanwhile – nothing changed, said`, [times > 0, kept, words.includes(more.ro ?? NOW_READONLY)], [true, true, true]);
    x.done?.();
  }
}
/** The open dialog confirmed (happy-dom doesn't close a form with method=dialog by itself everywhere). */
const confirmDialog = async (sel: string, button = '.btn.primary') => {
  const d = [...document.querySelectorAll<HTMLDialogElement>(sel)].pop()!;
  const e = new Event('submit', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'submitter', { value: d.querySelector(button) });
  d.querySelector('form')!.dispatchEvent(e);
  d.close();
  if (d.isConnected) d.dispatchEvent(new Event('close'));
  await settle();
};

// ---------------------------------------------------------------- the numbers given out to the crew
{
  const { unlockScenes, unlockPages } = await import('../src/unlock');
  const h = { project: () => p, readOnly: () => ro, say, refusedLate: () => say(NOW_READONLY) };
  await place('unlocked scene numbers', () => {
    p.sceneLock = { locked: true, numbers: { s1: '7', s2: '7A' } };
    return { act: () => unlockScenes(h), state: () => p.sceneLock };
  });
  await place('unlocked pages', () => {
    p.pageLock = { labels: ['1'] } as unknown as Project['pageLock'];
    return { act: () => unlockPages(h, (f) => f()), state: () => p.pageLock ?? null };
  });
}

// ---------------------------------------------------------------- Beat Board
{
  const { BeatBoard } = await import('../src/beatboard');
  const open = () => {
    const host = div();
    const ctx = () => board.setContext({ scenes: scenes(), blocks: p.blocks, pageSize: 'a4' });
    const board = new BeatBoard(host, {
      change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {},
      createScene: (b) => {
        p.blocks.push({ id: `n-${b.id}`, type: 'scene', text: 'INT.' });
        return `n-${b.id}`;
      },
    }, div());
    board.load(p.beatBoard);
    ctx();
    board.setVisible(true);
    return {
      host,
      board: board as unknown as { createMissingScenes(): Promise<void>; createMissingCards(): Promise<void>; select(s: unknown): void },
      state: () => [p.beatBoard.beats, p.blocks.length],
      load: (same: boolean) => (board.load(p.beatBoard, same), ctx()),
      readOnly: () => board.setReadOnly(true),
      text: () => host.textContent,
      done: () => host.remove(),
    };
  };
  await place('the missing scenes', () => {
    const b = newBeat(p.beatBoard, p.beatBoard.lanes[0].id, 0, { title: 'Hádka' });
    setCardTypes(p.beatBoard, [b.id], 'scene');
    const x = open();
    return { ...x, act: () => x.board.createMissingScenes() };
  });
  await place('cards for scenes', () => {
    const x = open();
    return { ...x, act: () => x.board.createMissingCards() };
  });
  for (const w of ['answer', 'fit'] as const)
    await place(`the picture of a card (${w})`, async () => {
      const b = newBeat(p.beatBoard, p.beatBoard.lanes[0].id, 0, { title: 'Hádka' });
      const x = open();
      x.board.select({ kind: 'beat', id: b.id });
      await settle();
      return { ...x, act: () => [...x.host.querySelectorAll<HTMLButtonElement>('button')].find((y) => y.textContent === '+ Obrázek')!.click() };
    }, { at: w });
}

// ---------------------------------------------------------------- Překlad
{
  const { TranslationView } = await import('../src/translationview');
  const { setTranslation, langIds } = await import('../src/translation');
  localStorage.setItem('aidraft.trLang', 'en');
  await place('a language of the translation deleted', () => {
    setTranslation(p, 'en', p.blocks[1], 'Jana drinks coffee.');
    const root = div();
    const v = new TranslationView(root, { project: () => p, scenes, change, status: () => {}, readOnly: () => ro, skipped: () => {}, say, sourceLang: () => 'cs', openBlock: () => {}, exportTranslation: () => {}, projectKey: () => 'local:x' }, div());
    v.setVisible(true);
    return { act: () => v.deleteLanguage(), state: () => langIds(p, 'en'), load: () => v.load(), done: () => root.remove() };
  });
}

// ---------------------------------------------------------------- pictures: the script, a shot, a Bible entry, a note
{
  const { ScriptImages } = await import('../src/scriptimageview');
  const { ShotView } = await import('../src/shotview');
  const { addShot } = await import('../src/shots');
  const { BibleView } = await import('../src/bibleview');
  const { ResearchView } = await import('../src/researchview');
  const { addNote, researchOf } = await import('../src/research');
  for (const w of ['answer', 'fit'] as const) {
    const script = (withImage: boolean) => {
      if (withImage) p.blocks.push({ id: 'i1', type: 'image', text: '', img: { src: 'stary', w: 10, h: 10 } } as Block);
      const wrap = div();
      const er = wrap.appendChild(make('div'));
      er.contentEditable = 'true';
      const ed = new ScriptEditor(er, { change: () => {}, caret: () => {} });
      ed.load(p.blocks);
      let added = 0;
      const si = new ScriptImages({ editor: ed, images: () => undefined, addImages: () => void added++, project: () => p, readOnly: () => ro, notify: say, showScript: () => {} });
      if (withImage) (ed as unknown as { imageAtCaret: unknown }).imageAtCaret = () => ({ id: 'i1', img: p.blocks[4].img });
      else ed.focusBlockEnd('a1');
      return { si, state: () => [added, ed.getBlocks().map((b) => [b.type, b.img?.src ?? ''])], load: () => ed.load(p.blocks), readOnly: () => ed.setReadOnly(true), done: () => wrap.remove() };
    };
    await place(`a picture into the script (${w})`, () => {
      const x = script(false);
      return { ...x, act: () => x.si.pick() };
    }, { at: w });
    await place(`the picture of the script replaced (${w})`, () => {
      const x = script(true);
      return { ...x, act: () => x.si.replace() };
    }, { at: w });
    await place(`the picture of a shot (${w})`, () => {
      const shot = addShot(p, 's1');
      const root = div();
      const v = new ShotView(root, { project: () => p, scenes, change, readOnly: () => ro, skipped: () => {}, openScene: () => undefined, say }, div());
      v.setVisible(true);
      return { act: () => (v as unknown as { setImage(id: string): void }).setImage(shot.id), state: () => p.shots, load: () => v.load(), done: () => root.remove() };
    }, { at: w });
    await place(`the picture of a Bible entry (${w})`, async () => {
      const jana = newEntity('character', 'JANA');
      p.bible.entities.push(jana);
      const root = div();
      const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => ro });
      v.setVisible(true);
      await v.focus(jana.id);
      await settle();
      const d = () => (v as unknown as { draft: { description: string; images: string[] } | null }).draft;
      d()!.description = 'rozepsané'; // (an entry being written stays shown over the project loaded)
      return {
        act: () => root.querySelector<HTMLButtonElement>('.bible-thumb.add')!.click(),
        state: () => d()?.images ?? [],
        load: (same, was) => {
          if (same) v.loadedAgain(was);
          v.refresh();
        },
        readOnly: () => v.refresh(),
        done: () => root.remove(),
      };
    }, { at: w });
    await place(`a picture into a note (${w})`, async () => {
      const n = addNote(p, { title: 'Kronika', text: 'Stará kronika' });
      const root = div();
      const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => ro, skipped: () => {}, say, openScene: () => {}, openEntity: () => {}, openCite: () => {}, images: () => undefined, addImages: () => {} });
      v.setVisible(true);
      root.querySelector<HTMLElement>(`.rs-item[data-id="${n.id}"]`)!.click();
      await settle();
      return { act: () => root.querySelector<HTMLButtonElement>('.rs-fmt-img')!.click(), state: () => researchOf(p).notes, load: () => v.load(), readOnly: () => v.refresh(), done: () => root.remove() };
    }, { at: w });
  }

  // „Uložit změny?“ of an entry of the Bible: written in the project it was asked for.
  await place('an entry of the Bible being written, saved on leaving it', async () => {
    const jana = newEntity('character', 'JANA');
    p.bible.entities.push(jana);
    const root = div();
    const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => ro });
    v.setVisible(true);
    await v.focus(jana.id);
    await settle();
    (v as unknown as { draft: { description: string } }).draft.description = 'rozepsané';
    return {
      act: async () => {
        const leave = v.confirmLeave();
        await settle();
        during();
        await confirmDialog('dialog.choose-dialog', 'button[value="save"]');
        await leave;
      },
      state: () => p.bible.entities.map((e) => e.description),
      load: (same, was) => {
        if (same) v.loadedAgain(was);
        v.refresh();
      },
      done: () => root.remove(),
    };
  }, { ro: null });

  // … and thrown away: the new entry asked for goes into the project it was asked for.
  for (const what of ['a new entry', 'a name of the script'] as const)
    await place(`${what} of the Bible, after the text being written is thrown away`, async () => {
      p.blocks.push({ id: 'c1', type: 'character', text: 'PETR' }, { id: 'd1', type: 'dialogue', text: 'Ahoj.' });
      const jana = newEntity('character', 'JANA');
      p.bible.entities.push(jana);
      const root = div();
      const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => ro });
      v.setVisible(true);
      await v.focus(jana.id);
      await settle();
      (v as unknown as { draft: { description: string } }).draft.description = 'rozepsané';
      return {
        act: async () => {
          root.querySelector<HTMLButtonElement>(what === 'a new entry' ? '.bible-tools .btn.primary' : '.bible-chip.add')!.click();
          await settle();
          during();
          await confirmDialog('dialog.choose-dialog', 'button[value="discard"]');
        },
        state: () => p.bible.entities.length,
        load: (same, was) => {
          if (same) v.loadedAgain(was);
          v.refresh();
        },
        done: () => root.remove(),
      };
    });

  // Sources from a file; then what to do with those already there.
  const { addRef } = await import('../src/research');
  for (const again of [false, true]) {
    const jpg = file;
    file = () => new File([JSON.stringify([{ id: 'x', type: 'book', title: 'Dějiny', author: [{ family: 'Novák', given: 'Jan' }], issued: { 'date-parts': [[2020]] }, DOI: '10.1/x' }])], 'z.json', { type: 'application/json' });
    await place(again ? 'sources already there (the choice)' : 'sources from a file', () => {
      if (again) addRef(p, { title: 'Dějiny', year: '2020', doi: '10.1/x', authors: [{ family: 'Novák', given: 'Jan' }] } as never);
      const root = div();
      const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => ro, skipped: () => {}, say, openScene: () => {}, openEntity: () => {}, openCite: () => {} });
      v.setVisible(true);
      return {
        act: async () => {
          const now = during;
          if (again) during = () => {};
          const run = v.importFile();
          if (again) {
            await settle(5);
            now();
            await confirmDialog('dialog.choose-dialog', 'button[value="add"]');
          }
          await run;
        },
        state: () => researchOf(p).refs, load: () => v.load(), done: () => root.remove(),
      };
    });
    file = jpg;
  }
}

// ---------------------------------------------------------------- what is deleted after a question (askDelete)
{
  const { BibleView } = await import('../src/bibleview');
  const { BudgetView } = await import('../src/budgetview');
  const { Stripboard } = await import('../src/stripboard');
  const { ScriptNotes } = await import('../src/scriptnotes');
  const { ResearchView } = await import('../src/researchview');
  const { addRef, addCite, researchOf } = await import('../src/research');
  const danger = (root: HTMLElement, words: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)!.startsWith(words))!;
  await place('an entry of the Bible deleted', async () => {
    const jana = newEntity('character', 'JANA');
    p.bible.entities.push(jana);
    const root = div();
    const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => ro });
    v.setVisible(true);
    await v.focus(jana.id);
    await settle();
    return { act: () => danger(root, 'Smazat postavu').click(), state: () => p.bible.entities, done: () => root.remove() };
  });
  await place('a daily rate removed', () => {
    p.bible.entities.push({ ...newEntity('character', 'JANA'), dayRate: 100 });
    const root = div();
    const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => ro, openInBible: () => {}, openSchedule: () => {} });
    v.setVisible(true);
    return { act: () => danger(root, 'Odebrat denní sazbu').click(), state: () => p.bible.entities[0].dayRate ?? 0, done: () => root.remove() };
  });
  await place('a shooting day deleted', () => {
    p.schedule.days = [{ id: 'd1', date: '', title: '', callTime: '', notes: 'Parkování', items: [] }];
    const root = div();
    const v = new Stripboard(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => ro, exportPdf: () => {} });
    v.setVisible(true);
    return { act: () => danger(root, 'Smazat den').click(), state: () => p.schedule.days, done: () => root.remove() };
  });
  for (const what of ['a note of the script', 'a tag of the notes'])
    await place(`${what} deleted`, () => {
      p.notes.push({ id: 'N1', blockId: 'a1', start: 0, end: 4, quote: 'Jana', tag: p.noteTags[0].id, text: 'Pozn', author: 'A', created: '2026-12-23T10:00:00Z', draft: '', resolved: false, replies: [] });
      const wrap = div();
      const ed = new ScriptEditor(wrap.appendChild(make('div')), { change: () => {}, caret: () => {} });
      ed.load(p.blocks);
      const panel = div();
      const v = new ScriptNotes({ editor: ed, paperWrap: wrap, panel, project: () => p, change, showPanel: () => {}, count: () => {} });
      v.open(true);
      (v as unknown as { renderTagRows(): void }).renderTagRows();
      const tags = (v as unknown as { tagDlg: HTMLDialogElement }).tagDlg;
      return {
        act: () => (what.startsWith('a note') ? panel.querySelector<HTMLButtonElement>('[data-id="N1"] .btn.danger')! : tags.querySelector<HTMLButtonElement>('[aria-label^="Smazat štítek"]')!).click(),
        state: () => [p.notes.length, p.noteTags.length],
        readOnly: () => document.body.classList.add('read-only'),
        done: () => (document.body.classList.remove('read-only'), wrap.remove(), panel.remove(), tags.remove()),
      };
    });
  await place('a source with its citations deleted', async () => {
    const ref = addRef(p, { title: 'Dějiny' });
    addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Jana' }, ref.id);
    const root = div();
    const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => ro, skipped: () => {}, say, openScene: () => {}, openEntity: () => {}, openCite: () => {} });
    v.setVisible(true);
    v.focusRef(ref.id);
    await settle();
    return { act: () => root.querySelector<HTMLButtonElement>('.rs-detail > .rs-acts .btn.danger')!.click(), state: () => researchOf(p).refs, done: () => root.remove() };
  });
}

// ---------------------------------------------------------------- names: a category, a version, a person; the revisions
{
  const { SceneBreakdown } = await import('../src/breakdown');
  await place('a category of the breakdown', () => {
    const root = div();
    const v = new SceneBreakdown(root, {
      project: () => p, scenes, currentScene: () => 0, step: (f: (q: Project) => boolean) => !ro && f(p), openInBible: () => {}, showPanel: () => {}, readOnly: () => ro, say, modeActive: () => true, toggleMode: () => {}, tag: () => {}, exportSheet: () => {},
      prompt: async () => (answered(), 'Drony'),
    } as never);
    v.open(true);
    return { act: () => root.querySelector<HTMLButtonElement>('.bd-key-btn.add')!.click(), state: () => p.bible.cats ?? [], done: () => root.remove() };
  });

  const { RevisionsView } = await import('../src/revisionsview');
  await place('the revisions cleared', () => {
    p.revisions.list.push({ id: 'r1', name: 'První', date: '2026-01-01', color: { name: 'Modrá', paper: '#cfe3ff', mark: '#1f5fbf' }, locked: false } as never);
    const v = new RevisionsView({
      project: () => p,
      revisions: { currentRevision: () => undefined, confirmClear: async () => (answered(), true), clearAll: () => void (p.revisions.list = []) } as never,
      step: (f) => !ro && (f(), true), readOnly: () => ro, lockPages: () => {}, unlockPages: async () => {}, markKeys: '', changed: () => {},
    });
    v.open();
    const d = [...document.querySelectorAll<HTMLDialogElement>('dialog.rev-dialog')].pop()!;
    return { act: () => d.querySelector<HTMLButtonElement>('[data-key="clear"]')!.click(), state: () => p.revisions.list, done: () => d.remove() };
  });

  const { VersionsDialog } = await import('../src/versionsview');
  const v = { key: 'k', proj: 'x', title: 'Film', name: '', kind: 'auto', at: 1, updatedAt: 1, stats: null } as never;
  const f = { fileId: 'F', vid: 'k', name: '', kind: 'auto', at: 1, size: 1, stats: null, inFolder: true } as never;
  const versions = (does: (d: { saveNamed(): unknown; restore(v: unknown, b: unknown): unknown; restoreDrive(f: unknown, b: unknown): unknown; trashDrive(f: unknown): unknown }) => unknown, drive = false) => () => {
    let done = 0;
    const d = new VersionsDialog({
      proj: () => 'x', list: async () => [], title: () => 'Film', driveApplies: () => false, copies: async () => new Map(), driveList: async () => ({ files: [], used: 0 }),
      readDrive: async () => (drive && answered(), { text: JSON.stringify(p), verified: true }), trashDrive: async () => (done++, null), retry: async () => true, online: () => true, blocks: () => p.blocks,
      saveNamed: async () => (done++, { kind: 'added', key: 'k' }), importFile: async () => '', read: async () => ({ content: '{}', missing: 1 }), restore: async () => (done++, ''),
      rename: async () => 'done', remove: async () => 'done', goTo: () => {}, prompt: async () => (answered(), 'Druhý draft'), confirm: async () => (answered(), true),
    } as never);
    return { act: () => does(d as never), state: () => done, text: () => d.el.textContent, done: () => d.el.remove() };
  };
  // (A version is kept beside the project: also of one that is read-only.)
  await place('a version named', versions((d) => d.saveNamed()), { ro: null });
  await place('a version opened without its pictures', versions((d) => d.restore(v, document.createElement('button'))), { ro: null });
  await place('a version on Drive opened', versions((d) => d.restoreDrive(f, document.createElement('button')), true), { ro: null });
  await place('a version on Drive into the trash', versions((d) => d.trashDrive(f)), { ro: null });

  const { WorkApp } = await import('../src/workapp');
  const { assignItems } = await import('../src/workmenus');
  const { setWorkMark, workOf } = await import('../src/work');
  const { sceneKey } = await import('../src/workdata');
  const { setAuthor } = await import('../src/identity');
  const LOCKED = 'Projekt je jen pro čtení – úkoly nejde měnit.';
  for (const item of ['Jiné jméno…', 'Já… (nastavit své jméno)'])
    await place(`a scene given to a person (${item})`, () => {
      setAuthor('');
      const app = new WorkApp({ project: () => p, scenes: () => [], readOnly: () => (ro ? LOCKED : null), uid: () => null, peers: () => [], recordSide() {}, undo() {}, redo() {}, changed() {}, notice: say, prompt: async () => (answered(), 'Jana'), locKey: () => null, openScene() {}, openCard() {} });
      const items = assignItems(app.ui, undefined, (x) => app.edit((w) => setWorkMark(w, sceneKey('s1'), { a: x })));
      return { act: () => items.find((i) => i.label === item)!.action!(), state: () => workOf(p).marks ?? [] };
    }, { ro: LOCKED });

  const { ChatApp } = await import('../src/chatapp');
  const { chatOf } = await import('../src/chat');
  await place('a message sent after the name was asked for', () => {
    setAuthor('');
    const app = new ChatApp({ project: () => p, readOnly: () => (ro ? LOCKED : null), user: () => null, guest: () => false, peers: () => [], changed() {}, recordSide() {}, notice: say, prompt: async () => (answered(), 'Jana'), ids: () => ({ pid: 'film12345', share: null, loc: 'local:C:/film' }), openNote() {}, openCard() {}, openTasks() {}, startSprint() {}, numbers: () => ({ pages: 1, scenes: 1, words: 10 }) });
    return { act: () => (app as unknown as { send(t: string, q: null): Promise<boolean> }).send('Ahoj', null), state: () => chatOf(p) };
  }, { ro: LOCKED });
  setAuthor('Jana');
}

// ---------------------------------------------------------------- citations: the source chosen in the dialog
{
  const { CiteMarks } = await import('../src/citeview');
  const { citeField } = await import('../src/textrefsview');
  const { addRef, researchOf } = await import('../src/research');
  const choose = async () => {
    const d = document.querySelector<HTMLDialogElement>('dialog.cite-dialog')!;
    const l = d.querySelector<HTMLSelectElement>('.cite-list')!;
    l.value = researchOf(p).refs[0].id;
    l.dispatchEvent(new Event('change'));
    during();
    await confirmDialog('dialog.cite-dialog');
  };
  await place('a citation in the script', () => {
    addRef(p, { title: 'Dějiny' });
    const wrap = div();
    const er = wrap.appendChild(make('div'));
    er.contentEditable = 'true';
    const ed = new ScriptEditor(er, { change: () => {}, caret: () => {} });
    ed.load(p.blocks);
    const m = new CiteMarks({ editor: ed, paperWrap: wrap, project: () => p, readOnly: () => ro, step: (f) => !ro && f(p), say, openRef: () => {}, openResearch: () => {} });
    const act = async () => {
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(ed.rangeFor('a1', 0, 4)!);
      m.insert();
      await choose();
    };
    return { act, state: () => researchOf(p).cites, load: () => ed.load(p.blocks), done: () => wrap.remove() };
  });
  await place('a citation in the text of a card', () => {
    addRef(p, { title: 'Dějiny', year: '2020' });
    const f = document.body.appendChild(make('textarea')) as HTMLTextAreaElement;
    f.value = 'Text ';
    const c = citeField(f, { project: () => p, readOnly: () => ro, say, openRef: () => {}, openResearch: () => {} });
    return { act: () => (c.insert(), choose()), state: () => f.value, done: () => f.remove() };
  });
}

// ---------------------------------------------------------------- a branch from a chosen file; the season's episodes
{
  const { BranchView } = await import('../src/branchview');
  const { makeBranch } = await import('../src/branches');
  const begin = async (known: boolean) => {
    p.branches = [{ id: 'b1', name: 'Varianta', at: 1, state: 'active', st: 1 }];
    const made = await makeBranch(p, { id: 'b1', name: 'Varianta', at: 1 }, 'Film');
    if ('error' in made) throw new Error(made.error);
    const branch = normalizeProject(clone(made));
    branch.blocks.push({ id: 'n1', type: 'action', text: 'Z větve.' });
    if (!known) p.branches = [];
    let asks = true;
    let picks = false;
    const v = new BranchView({
      project: () => p, name: () => 'Film', locKey: () => null, refused: () => ro, guest: () => false, openAsNew: async () => null, openKey: async () => true, readKey: async () => '',
      pickFile: async () => (picks && answered(), { content: JSON.stringify(branch) }), rewriteKey: async () => 'left', openElsewhere: async () => false,
      keepVersion: async () => false, applyMerged: (q: Project) => ((p = clone(q)), null), keepImages: async () => undefined, recordSide: () => undefined, changed: () => undefined, author: () => '', say, prompt: async () => null,
      confirm: async () => (asks && answered(), true),
    } as never);
    const preview = () => document.querySelector<HTMLDialogElement>('.merge-dialog[open]');
    document.querySelectorAll('.merge-dialog').forEach((d) => d.remove());
    return { v, preview, set: (a: boolean, f: boolean) => ([asks, picks] = [a, f]), text: () => [...document.querySelectorAll('dialog')].map((d) => d.textContent).join('\n'), state: () => !!preview(), done: () => document.querySelectorAll('.merge-dialog').forEach((d) => d.remove()) };
  };
  await place('a branch from a chosen file', async () => {
    const x = await begin(true);
    x.set(false, true);
    return { ...x, act: () => x.v.mergeRecord(null) };
  });
  await place('a branch this project does not know', async () => {
    const x = await begin(false);
    return { ...x, act: () => x.v.mergeRecord(null) };
  });
  await place('a merge without a version kept', async () => {
    const x = await begin(true);
    x.set(false, false);
    await x.v.mergeRecord(null);
    x.set(true, false);
    return { ...x, act: () => x.preview()!.querySelector<HTMLButtonElement>('.mrg-merge')!.click(), state: () => p.blocks.length };
  });

  const { SeasonView, rememberEpisode } = await import('../src/seasonview');
  const { newSeason } = await import('../src/season');
  for (const kind of ['episode', 'season'] as const)
    for (const wait of ['question', 'file'] as const)
      await place(`the file of the ${kind} looked for (${wait})`, () => {
        let opened = 0;
        const sid = `h${kind}${wait}${Math.random()}`;
        p = newSeason('Hotel', 1);
        const eid = p.beatBoard.acts[0].id;
        p.season!.id = sid;
        const ep = newProject();
        ep.episode = { sid, eid } as never;
        const file = kind === 'episode' ? ep : clone(p);
        if (kind === 'season') p = ep;
        const v = new SeasonView({
          project: () => p, shown: () => p, locKey: () => 'local:tady', refused: () => ro, readKey: async () => '', openKey: async () => (opened++, false),
          pickFile: async () => (wait === 'file' && answered(), { content: JSON.stringify(file), key: `local:${sid}` }), createNear: async () => ({ error: '' }), apply: () => {}, showBeat: () => {}, author: () => '', say,
          confirm: async () => (wait === 'question' && answered(), true),
        });
        return { act: () => (kind === 'episode' ? v.openEpisode(eid, null) : v.openSeason(null)), state: () => opened, text: () => v.el.textContent, done: () => v.el.remove() };
      }, { ro: null });
  {
    // Another project after the first of three files: the rest is not made, and it is said once, without „nothing changed“.
    p = newSeason('Hotel', 3);
    let n = 0;
    let at2 = 'local:serie';
    const v = new SeasonView({
      project: () => p, shown: () => p, locKey: () => at2, refused: () => false, readKey: async () => '', openKey: async () => false, pickFile: async () => null,
      createNear: async () => (n++, (at2 = 'local:jiny'), { key: 'local:nova' }), apply: () => {}, showBeat: () => {}, author: () => '', say, confirm: async () => true,
    });
    said = [];
    await v.createEpisodes();
    const words = said.join(' ') || (v.el.textContent ?? '');
    eq('episodes: another project after the first – the rest not made, said', [n, words.includes('Vytvořen 1 scénář epizody'), words.includes('Další se nevytvořily'), words.includes('nic se nezměnilo'), words.includes('otevřete je tady')], [1, true, true, false, false]);
    v.el.remove();
  }
  let made = 0;
  await place('an episode whose script can\'t be read', async () => {
    made = 0;
    p = newSeason('Hotel', 1);
    await rememberEpisode(p.season!.id, p.beatBoard.acts[0].id, 'local:epizoda');
    let asked = 0;
    let where = 'local:serie';
    const v = new SeasonView({
      project: () => p, shown: () => p, locKey: () => where, refused: () => ro, readKey: async () => { throw new Error('Přístup byl odepřen.'); }, openKey: async () => false, pickFile: async () => null,
      createNear: async () => (made++, { key: 'local:nova' }), apply: () => {}, showBeat: () => {}, author: () => '', say,
      confirm: async () => (++asked === 2 && answered(), true),
    });
    return { act: () => v.createEpisodes(), state: () => made, load: (same) => void (same || (where = 'local:jiny')), text: () => v.el.textContent, done: () => v.el.remove() };
  });
}

// ---------------------------------------------------------------- the paper, the target: the dialogs after the answer
{
  const { PageTargetView, TARGET_CHANGED } = await import('../src/pagetargetview');
  p = base();
  p.pageLayout = { target: 5 } as never;
  said = [];
  const v = new PageTargetView({
    project: () => p, pages: () => 1, locked: () => null, say, openSettings: () => {}, flush: () => {}, undo: () => {}, redo: () => {},
    step: async () => {
      await wait(1); // (one timer only: the five of `settle` take up to 80 ms on Windows, more than is waited below)
      p = clone(p);
      p.pageLayout = { target: 9 } as never;
      anotherProject();
      return false;
    },
  });
  v.open();
  const input = v.dlg.querySelector<HTMLInputElement>('input[name="target"]')!;
  input.value = '7';
  v.dlg.querySelector<HTMLButtonElement>('[data-act="set"]')!.click();
  await wait(60);
  eq('the target: another project – its own shown, not said to be a colleague\'s change', [input.value, said.includes(TARGET_CHANGED)], ['9', false]);
  v.dlg.remove();

  // The dialogs left open over another project: what is written there is not for it.
  await place('the target written in the open dialog', () => {
    const w = new PageTargetView({
      project: () => p, pages: () => 1, locked: () => null, say, openSettings: () => {}, flush: () => {}, undo: () => {}, redo: () => {},
      step: () => (stepped++, true),
    });
    let stepped = 0;
    w.open();
    const field = w.dlg.querySelector<HTMLInputElement>('input[name="target"]')!;
    field.value = '7';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    // Written on after the other project opened, then the button pressed: the field left first (`change`), then the click.
    const act = () => {
      field.focus();
      during();
      w.refresh();
      field.value = '72';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      w.dlg.querySelector<HTMLButtonElement>('[data-act="set"]')!.click();
    };
    return { act, state: () => stepped, done: () => w.dlg.remove() };
  }, { ro: null });
  const { TitlePageView } = await import('../src/titlepageview');
  await place('the title page written in the open dialog', async () => {
    const d = document.body.appendChild(make('dialog')) as HTMLDialogElement;
    let saves = 0;
    const t = new TitlePageView(d, { project: () => p, locked: () => null, pages: () => ({ pageCount: 1 }), save: () => (saves++, true) });
    t.open('title');
    await settle();
    d.querySelector<HTMLInputElement>('[name="title"]')!.value = 'Napsané v tom prvním';
    return { act: () => (during(), (t as unknown as { save(): void }).save()), state: () => saves, text: () => d.textContent, done: () => d.remove() };
  }, { ro: null });
  const { ScriptNotes } = await import('../src/scriptnotes');
  await place('a note written in the open dialog', () => {
    const wrap = div();
    const ed = new ScriptEditor(wrap.appendChild(make('div')), { change: () => {}, caret: () => {} });
    ed.load(p.blocks);
    const panel = div();
    const v = new ScriptNotes({ editor: ed, paperWrap: wrap, panel, project: () => p, change, showPanel: () => {}, count: () => {} });
    const dlg = (v as unknown as { noteDlg: HTMLDialogElement }).noteDlg;
    (v as unknown as { openNoteDialog(n: null, a: unknown): void }).openNoteDialog(null, { blockId: 'a1', start: 0, end: 4, quote: 'Jana' });
    dlg.querySelector('textarea')!.value = 'Pozn';
    dlg.querySelector<HTMLInputElement>('[name="author"]')!.value = 'Eva';
    return {
      act: () => (during(), dlg.querySelector('form')!.onsubmit!({ submitter: { value: 'save' }, preventDefault: () => {} } as never)),
      state: () => p.notes.length,
      done: () => (wrap.remove(), panel.remove(), dlg.remove()),
    };
  }, { ro: null });
  for (const other of [true, false]) {
    const d = document.body.appendChild(make('dialog')) as HTMLDialogElement;
    const t = new TitlePageView(d, { project: () => p, locked: () => null, pages: () => ({ pageCount: 1 }), save: async () => (await wait(1), other && anotherProject(), false) }); // (one timer only, as above)
    t.open('title');
    await settle();
    const f = d.querySelector<HTMLInputElement>('[name="title"]')!;
    f.value = 'Napsané v tom prvním';
    (t as unknown as { save(): void }).save();
    await wait(60);
    eq(`the title page: ${other ? 'another project – closed, what was written is not offered to it' : 'declined – stays open'}`, d.open, !other);
    d.remove();
  }
}

// ---------------------------------------------------------------- a merge that could not be shown
{
  const { MergeFailed } = await import('../src/mergefailed');
  for (const [n, name, answers, differs] of [[1, 'opened again from Drive', [true], false], [2, 'saved elsewhere', [false, true], false], [1, 'saved elsewhere (more than the merge has)', [true], true]] as const)
    await place(`a merge that could not be shown, ${name}`, () => {
      let done = 0;
      let asked = 0;
      const m = new MergeFailed({
        ask: async () => (++asked === n && answered(), answers[asked - 1] ?? false),
        name: () => 'Film', content: () => ({ ...p }), commit: () => {}, saveAs: async () => done++, reopen: async () => done++,
      });
      return { act: () => m.offer('d1', differs), state: () => done };
    }, { ro: null });
}

// ---------------------------------------------------------------- main.ts (it can't be loaded here)
{
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const fn = (from: string) => main.slice(main.indexOf(from), main.indexOf('\n}', main.indexOf(from)));
  const lock = fn('async function toggleSceneLock()');
  eq('main.ts: the numbers unlocked through unlock.ts, nothing after a refusal', [lock.includes('if (!(await unlockScenes(unlockHost))) return;'), fn('async function unlockPagesNow()').includes('await unlockPages(unlockHost, '), /await ask\(/.test(lock)], [true, true, false]);
  const waits: [string, string, RegExp][] = [
    ['the page layout', fn('function pageLayoutStep('), /ok && here\(\) && /],
    ['the title page', fn('function titleStep('), /ok && here\(\) && /],
    ['a fix of the script check', main.slice(main.indexOf('  fix: async (f) => {'), main.indexOf('    let side: StepSide | undefined;')), /mode = pick;[\s\S]*?if \(!still\(\)\) return \{ error: OTHER_PROJECT \};[\s\S]*?applyFix/],
    ['a version from a file', fn('async function importVersionFile()'), /if \(!f\) return '';\s+if \(!still\(\)\) return OTHER_PROJECT;/],
    ['a copy of a locked project', fn('async function workOnCopy()'), /Přesto pokračovat[\s\S]*?if \(!here\(\)\) return;[\s\S]*?JSON\.parse/],
    ['a damaged file replaced', fn('async function askReplaceDamaged('), /cancel: 'Zrušit' \}\) && here\(\)\) await cmdSaveAs[\s\S]*?if \(!yes \|\| !here\(\)\) return;[\s\S]*?else if \(r\.kind === 'stale'\) here\(\);/],
    ['the project renamed', fn(/async function rename(Project|Now)\(/.exec(main)![0]), /flush\(\);\s+if \(!here\(\)\) return false;[\s\S]*?if \(!here\(\)\) return false;\s+await store\.rename/],
    ['saved as', fn('async function cmdSaveAs('), /\|\| !here\(\)\)\) return;[\s\S]*?if \(e instanceof StaleOpen\) return void \(here\(\) && showNotice\('Uložit jako se nedokončilo/],
    ['taken over from another window', fn('async function cmdTakeOver('), /if \(store\.editKey !== key\) return showNotice\(OTHER_PROJECT, 0\);/],
  ];
  for (const [name, src, after] of waits) {
    const taken = src.search(/const key = store\.editKey;|holdsHere\(|sameProjectStill\(\)|\bholds\(\)/);
    const wait1 = src.search(/await (ask|chooseAction|openScript|mayLose)\(|askLocked\(q\)|pick = await/);
    eq(`main.ts: ${name} – the project taken before the wait, asked about after it`, [taken >= 0 && (wait1 < 0 || taken < wait1), after.test(src)], [true, true]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
