// The stash in a DOM (#355, D-173): the real ScriptEditor and the Odkladiště panel – move a selection into the
// stash, edit an item's small document, return it at the caret, omit / restore a scene, rename and delete an
// item; each one step of the script's Zpět / Znovu (the script and the stash together); read-only refused.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { StashView } = await import('../src/stashview');
const { newProject } = await import('../src/types');
const { addItem, itemBlocks, removeItem, stashItems } = await import('../src/stash');
const { captureFocus, restoreFocus } = await import('../src/focusreturn');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. BYT - NOC' },
  { id: 'a1', type: 'action', text: 'Hana čte knihu.' },
  { id: 'c1', type: 'character', text: 'HANA' },
  { id: 'd1', type: 'dialogue', text: 'Kde jsi byl?' },
  { id: 's2', type: 'scene', text: 'EXT. ULICE - NOC' },
  { id: 'a2', type: 'action', text: 'Prší.' },
]);
const root = document.createElement('div');
root.contentEditable = 'true';
const panel = document.createElement('aside');
panel.hidden = true;
document.body.append(root, panel);
const told: string[] = [];
const ed = new ScriptEditor(root, {
  change: () => void told.push('change'),
  caret: () => {},
  textMoved: (m) => (told.push(m.pieces.map((x) => `${x.from}:${x.start}-${x.end}`).join(' ')), null),
});
ed.load(p.blocks);
await settle();

let ro = false;
const said: string[] = [];
const view: InstanceType<typeof StashView> = new StashView(panel, {
  editor: ed,
  project: () => p,
  refused: () => {
    if (ro) said.push('jen pro čtení');
    return ro;
  },
  readOnly: () => ro,
  // As the app's refresh: the editor's script into the project.
  sync: () => void (p.blocks = ed.getBlocks()),
  // As the app's: saved and sent, the panel drawn again.
  changed: () => {
    p.blocks = ed.getBlocks();
    view.refresh();
  },
  say: (t) => said.push(t),
  showPanel: (open) => void (panel.hidden = !open),
  restoreCaret: () => {},
  showScript: () => {},
});
const texts = () => ed.getBlocks().map((b) => b.text);
const undo = () => {
  ed.undo();
  p.blocks = ed.getBlocks();
};
const redo = () => {
  ed.redo();
  p.blocks = ed.getBlocks();
};
const before = texts();

// ---- a selection across paragraphs into the stash: one step; undo / redo both together
{
  ed.selectRange('a1', 5, 15); // „čte knihu.“
  // A selection over three paragraphs: from a1 offset 5 to d1 offset 3.
  const sel = window.getSelection()!;
  const r = document.createRange();
  const a = ed.rangeFor('a1', 5, 5)!;
  const b = ed.rangeFor('d1', 3, 3)!;
  r.setStart(a.startContainer, a.startOffset);
  r.setEnd(b.startContainer, b.startOffset);
  sel.removeAllRanges();
  sel.addRange(r);
  view.take();
  await settle();
  eq('moved: the script without the selection', texts(), ['INT. BYT - NOC', 'Hana ', ' jsi byl?', 'EXT. ULICE - NOC', 'Prší.']);
  const it = stashItems(p)[0];
  eq('…the stash has it (types kept, the cue its id)', itemBlocks(p, it.id).map((b) => [b.type, b.text]), [['action', 'čte knihu.'], ['character', 'HANA'], ['dialogue', 'Kde']]);
  eq('…the panel opened and lists it', [panel.hidden, panel.querySelectorAll('.stash-item').length], [false, 1]);
  undo();
  eq('undo: the script and the stash as before', [texts(), stashItems(p).length], [before, 0]);
  redo();
  eq('redo: moved again', [texts().length, stashItems(p).length], [5, 1]);
  undo();
}

// ---- a caret takes its paragraph; return at the caret (the item leaves the stash)
{
  ed.selectRange('d1', 2, 2);
  view.take();
  eq('a caret: its whole paragraph', [texts().includes('Kde jsi byl?'), itemBlocks(p, stashItems(p)[0].id).map((b) => b.id)], [false, ['d1']]);
  ed.selectRange('a2', 5, 5);
  const back = [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === 'Vrátit do scénáře')!;
  back.click();
  await settle();
  eq('returned after the caret’s paragraph (its id kept)', ed.getBlocks().slice(-2).map((b) => [b.id, b.text]), [['a2', 'Prší.'], ['d1', 'Kde jsi byl?']]);
  eq('…the item left the stash', stashItems(p).length, 0);
  undo();
  eq('undo: back in the stash', [texts().includes('Kde jsi byl?'), stashItems(p).length], [false, 1]);
  // Into the middle of a paragraph (#790): its rest goes to a new one, said before the change is.
  ed.selectRange('a2', 2, 2);
  told.length = 0;
  [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === 'Vrátit do scénáře')!.click();
  await settle();
  eq('returned into the middle: what moved is said first', [texts().slice(-3), told.slice(0, 2)], [['Pr', 'Kde jsi byl?', 'ší.'], ['a2:0-2 a2:2-5', 'change']]);
  undo();
  undo();
  eq('undo again: the script as at first', texts(), before);
}

// ---- an item's small document: edited and saved, with its own history
{
  ed.selectRange('a2', 0, 0);
  view.take();
  const item = stashItems(p)[0];
  const edit = [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === 'Upravit')!;
  // #535 (as #506): the device checks spelling in its own language only – an English device, a Czech script.
  const lang = Object.getOwnPropertyDescriptor(navigator, 'language');
  Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
  edit.click();
  await settle();
  const doc = panel.querySelector<HTMLElement>('.stash-doc');
  eq('#535 a Czech item on an English device: no device spelling check', doc?.spellcheck, false);
  // #535 after the manual test: the item's editor is made once and kept – it follows the script's language on
  // every opening and when the language changes while it is open; the titles too.
  const titles = () => [...panel.querySelectorAll<HTMLInputElement>('.stash-title')].map((t) => t.spellcheck);
  eq('#535 … the titles too (Czech on an English device: off)', titles(), [false]);
  p.meta = { ...p.meta, lang: 'en' } as typeof p.meta;
  view.refresh();
  eq('#535 the script switched to English while open: the document and the titles checked, lang en', [doc?.spellcheck, doc?.lang, titles()], [true, 'en', [true]]);
  const toggleBtn = (label: string) => [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === label)!;
  toggleBtn('Zavřít').click();
  p.meta = { ...p.meta, lang: 'cs' } as typeof p.meta;
  toggleBtn('Upravit').click();
  await settle();
  eq('#535 back to Czech, the item opened again (the same editor): off again, lang cs', [panel.querySelector<HTMLElement>('.stash-doc') === doc, doc?.spellcheck, doc?.lang, titles()], [true, false, 'cs', [false]]);
  // #535 after the second manual test: a Czech device, a Czech script – typing in the document (each keystroke
  // saves it and refreshes the panel) never writes `spellcheck` / `lang` again. Chromium takes a script's setting
  // of spellcheck to on as no user's action and stops the page's pending spelling check (src/spell/system.ts
  // setSpellcheck): written on every keystroke, the words typed were never underlined.
  Object.defineProperty(navigator, 'language', { value: 'cs-CZ', configurable: true });
  view.refresh();
  eq('#535 a Czech item on a Czech device: checked, lang cs', [doc?.spellcheck, doc?.lang, titles()], [true, 'cs', [true]]);
  // Every write of the two properties counted (the real setters called) – on the document and on the title.
  const writes: string[] = [];
  const spy = (el: HTMLElement, who: string) => {
    for (const name of ['spellcheck', 'lang'] as const) {
      // The DOM's accessor (on a prototype) – or, where the test DOM keeps it as a plain value on the element, that.
      let proto: object | null = el;
      let d: PropertyDescriptor | undefined;
      while (proto && !(d = Object.getOwnPropertyDescriptor(proto, name))) proto = Object.getPrototypeOf(proto);
      let value: unknown = d && 'value' in d ? d.value : undefined;
      const get = d?.get ?? (() => value);
      const set =
        d?.set ??
        ((v: unknown) => {
          value = v;
        });
      if (d && !d.get && !('value' in d)) throw new Error(`no ${name} setter`);
      Object.defineProperty(el, name, {
        configurable: true,
        get() {
          return get.call(this);
        },
        set(v: unknown) {
          writes.push(`${who}:${name}`);
          set.call(this, v);
        },
      });
    }
  };
  spy(doc!, 'doc');
  spy(panel.querySelector<HTMLElement>('.stash-title')!, 'title');
  eq('the document opens with the item’s paragraphs', [!!doc, doc ? [...doc.querySelectorAll('.el')].map((e) => e.textContent) : []], [true, ['Prší.']]);
  const el = doc!.querySelector<HTMLElement>('.el')!;
  el.textContent = 'Leje jako z konve.';
  el.dispatchEvent(new Event('input', { bubbles: true }));
  view.refresh();
  view.endTyping();
  view.refresh();
  await settle();
  eq('…an edit is saved into the item', itemBlocks(p, item.id).map((b) => b.text), ['Leje jako z konve.']);
  eq('#535 typing in the document and the refreshes after it: spellcheck and lang never written again', writes, []);
  p.meta = { ...p.meta, lang: 'en' } as typeof p.meta;
  view.refresh();
  eq('#535 … a change of the script’s language still writes them (Czech device, English script: off, lang en)', [writes.filter((w) => w.startsWith('doc:')).sort(), doc?.spellcheck, doc?.lang, titles()], [['doc:lang', 'doc:spellcheck'], false, 'en', [false]]);
  p.meta = { ...p.meta, lang: 'cs' } as typeof p.meta;
  view.refresh();
  const kept = { spellcheck: doc!.spellcheck, lang: doc!.lang };
  delete (doc as unknown as { spellcheck?: boolean }).spellcheck;
  delete (doc as unknown as { lang?: string }).lang;
  Object.assign(doc!, kept);
  if (lang) Object.defineProperty(navigator, 'language', lang);
  else delete (navigator as unknown as { language?: string }).language;
  const title = panel.querySelector<HTMLInputElement>('.stash-title')!;
  title.value = 'Déšť';
  title.dispatchEvent(new Event('change'));
  eq('renamed (one step)', stashItems(p)[0].title, 'Déšť');
  undo();
  eq('undo: the old title', stashItems(p)[0].title, '');
  const del = [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === 'Smazat')!;
  del.click();
  eq('deleted', stashItems(p).length, 0);
  undo();
  eq('undo: the item is back with the edited text', itemBlocks(p, item.id).map((b) => b.text), ['Leje jako z konve.']);
  undo();
  eq('undo: back in the script (as it was moved)', texts(), before);
  eq('…the item edited after the move stays in the stash too (nothing lost) and it is said', [itemBlocks(p, item.id).map((b) => b.text), said.includes('Část odkladiště se mezitím změnila – zůstala, jak je.')], [['Leje jako z konve.'], true]);
}

// ---- omit / restore a scene: the heading stays (its id), marked; one step each
{
  view.omit('s1');
  eq('omitted: OMITTED, the content in the stash', texts(), ['OMITTED', 'EXT. ULICE - NOC', 'Prší.']);
  eq('…the heading keeps its id and is marked (its number stays, a tooltip says why)', [ed.getBlocks()[0].id, ed.blockEl('s1')?.dataset.omitted, ed.blockEl('s1')?.title], ['s1', '1', 'Vypuštěná scéna – obsah je v odkladišti']);
  eq('…it is omitted', view.isOmitted('s1'), true);
  view.unomit('s1');
  eq('restored: the script as before', texts(), before);
  eq('…no mark, no tooltip', [ed.blockEl('s1')?.dataset.omitted, ed.blockEl('s1')?.hasAttribute('title')], [undefined, false]);
  undo();
  eq('undo the restore: omitted again', texts()[0], 'OMITTED');
  undo();
  eq('undo the omission: as before', texts(), before);
}

// ---- #535: the command palette over an open item (its text focused): a change meanwhile never draws the panel
// again – the item's text (its editor, its caret) stays where the palette gives the focus back.
{
  ed.selectRange('a2', 0, 0);
  view.take();
  [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === 'Upravit')!.click();
  await settle();
  const doc = panel.querySelector<HTMLElement>('.stash-doc')!;
  const li = doc.parentElement;
  doc.focus();
  const held = captureFocus();
  const pal = document.createElement('dialog');
  const palInput = document.createElement('input');
  pal.append(palInput);
  document.body.append(pal);
  pal.setAttribute('open', '');
  palInput.focus();
  // A collaborator's change (another item renamed) while the palette is open.
  stashItems(p).slice(-1)[0].title = 'Od kolegy';
  view.refresh();
  eq('#535 a change while the palette is open: the panel not drawn again (the item\'s text where it was)', [doc.isConnected, doc.parentElement === li], [true, true]);
  pal.removeAttribute('open');
  eq('… the focus back in the item\'s text', [restoreFocus(held), document.activeElement === doc], [true, true]);
  pal.remove();
  [...panel.querySelectorAll<HTMLButtonElement>('.stash-actions button')].find((b) => b.textContent === 'Zavřít')?.click();
  (document.activeElement as HTMLElement | null)?.blur();
  view.refresh();
  undo();
}

// ---- #653: a deleted item goes at once, though its button has the focus; the focus on the neighbour or the panel
{
  for (const it of [...stashItems(p)]) removeItem(p, it.id);
  const add = (text: string) => {
    const r = addItem(p, [{ id: `n-${text}`, type: 'action', text }]);
    if ('error' in r) throw new Error(r.error);
  };
  for (const x of ['Jedna', 'Dva', 'Tři', 'Čtyři']) add(x);
  view.refresh();
  const li = (text: string) => [...panel.querySelectorAll<HTMLElement>('.stash-item')].find((x) => x.querySelector('.stash-preview')?.textContent === text);
  const shown = () => [...panel.querySelectorAll('.stash-item .stash-preview')].map((x) => x.textContent);
  const act = (text: string, a: string) => li(text)!.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!;
  /** The item and the button with the focus. */
  const at = () => {
    const a = document.activeElement as HTMLElement;
    return a === panel ? 'panel' : [a.closest('.stash-item')?.querySelector('.stash-preview')?.textContent, a.dataset.act ?? a.className];
  };
  const order = shown();
  eq('(four items)', order.length, 4);
  const [first, second, third, last] = order as string[];
  said.length = 0;
  act(second, 'del').focus();
  act(second, 'del').click();
  eq('#653 the middle one deleted: gone from the screen at once', shown(), [first, third, last]);
  eq('… the focus on the next one, not on its „Smazat“', at(), [third, 'toggle']);
  eq('… said as before, nothing of a collaborator', said, ['Položka je smazaná. Zpět ji vrátí (Ctrl+Z).']);
  undo();
  eq('… Zpět: back on the screen (the caret in the script, as every Zpět)', [shown(), root.contains(document.activeElement)], [order, true]);
  act(last, 'del').focus();
  act(last, 'del').click();
  eq('#653 the last one: the focus on the one before', [shown(), at()], [[first, second, third], [third, 'toggle']]);
  undo();
  (document.activeElement as HTMLElement).blur();
  act(first, 'del').click(); // a button the click gives no focus (Safari)
  eq('#653 the first one, clicked without the focus: the next one', [shown(), at()], [[second, third, last], [second, 'toggle']]);
  redo();
  undo();
  eq('(all back)', shown(), order);
  // Gone from elsewhere with the focus on its button: the neighbour too.
  act(first, 'back').focus();
  const [kept, id] = [JSON.stringify(p.stash), li(first)!.dataset.id!];
  removeItem(p, id);
  view.refresh();
  eq('#653 deleted by a collaborator under a focused button: the neighbour', [shown(), at()], [[second, third, last], [second, 'toggle']]);
  p.stash = JSON.parse(kept);
  view.refresh();
  // Only one shown by the filter: no neighbour, the panel.
  const filter = panel.querySelector<HTMLInputElement>('.stash-filter')!;
  filter.focus();
  filter.value = second;
  filter.dispatchEvent(new Event('input'));
  act(second, 'del').focus();
  act(second, 'del').click();
  eq('#653 none left (filtered): the focus on the panel', [shown(), at(), panel.querySelector<HTMLInputElement>('.stash-filter')!.value], [[], 'panel', second]);
  undo();
  const f2 = panel.querySelector<HTMLInputElement>('.stash-filter')!;
  f2.value = '';
  f2.dispatchEvent(new Event('input'));
  // A change from elsewhere with a button focused: drawn, the focus on the same button.
  act(third, 'back').focus();
  removeItem(p, li(first)!.dataset.id!);
  view.refresh();
  eq('#653 a change from elsewhere under a focused button: drawn, the same button', [shown(), at()], [[second, third, last], [third, 'back']]);
  // Closing an item keeps the focus on its button.
  act(second, 'toggle').click();
  await settle();
  const open = panel.querySelector<HTMLElement>('.stash-doc')!.closest('.stash-item')!.querySelector<HTMLButtonElement>('[data-act="toggle"]')!;
  open.focus();
  open.click();
  eq('#653 „Zavřít“ keeps the focus on „Upravit“', at(), [second, 'toggle']);

  // What is being written stays: a title, the filter, an open item – what came is drawn around it (#696).
  const outside = document.createElement('button');
  document.body.append(outside);
  add('Pět');
  view.refresh();
  for (const what of ['title', 'filter', 'doc'] as const) {
    const n = shown().length;
    if (what === 'doc') {
      act(third, 'toggle').click();
      await settle();
    }
    const el = what === 'title' ? li(third)!.querySelector<HTMLInputElement>('.stash-title')! : what === 'filter' ? panel.querySelector<HTMLInputElement>('.stash-filter')! : panel.querySelector<HTMLElement>('.stash-doc')!;
    const place = el.parentElement;
    el.focus();
    if (what === 'title') (el as HTMLInputElement).value = 'Rozepsaný ná';
    add(`Od kolegy ${what}`);
    view.refresh();
    await settle();
    eq(`#653 ${what}: being written in, all is drawn around it`, [el.isConnected, el.parentElement === place, document.activeElement === el, panel.querySelectorAll('.stash-item').length], [true, true, true, n + 1]);
    if (what === 'title') eq('… the text written stays', (el as HTMLInputElement).value, 'Rozepsaný ná');
    outside.focus();
    await settle();
    eq(`#653 ${what} left: what came is drawn`, [panel.querySelectorAll('.stash-item').length, document.activeElement === outside], [n + 1, true]);
  }
  // A title only focused shows what a collaborator wrote.
  {
    const title = li(third)?.querySelector<HTMLInputElement>('.stash-title') ?? panel.querySelector<HTMLInputElement>('.stash-title')!;
    title.focus();
    const id = title.closest<HTMLElement>('.stash-item')!.dataset.id;
    stashItems(p).find((x) => x.id === id)!.title = 'Název od kolegy';
    view.refresh();
    eq('#653 a title only focused: the same field, with the collaborator’s text', [title.isConnected, title.value], [true, 'Název od kolegy']);
    outside.focus();
    await settle();
  }
  // The palette open over a button: it comes back to it.
  {
    const btn = act(second, 'back');
    btn.focus();
    const held = captureFocus();
    const pal = document.createElement('dialog');
    const input = pal.appendChild(document.createElement('input'));
    document.body.append(pal);
    pal.setAttribute('open', '');
    input.focus();
    add('Pod paletou');
    view.refresh();
    pal.removeAttribute('open');
    eq('#653 the palette over a button: not drawn under it, the focus back', [restoreFocus(held), document.activeElement === btn], [true, true]);
    pal.remove();
    outside.focus();
    await settle();
  }
  // A held key goes on to no other button.
  {
    const key = (repeat: boolean) => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true });
      act(second, 'toggle').dispatchEvent(e);
      return e.defaultPrevented;
    };
    eq('#653 Enter held: only its first press counts', [key(false), key(true)], [false, true]);
  }
  // The space bar down on a button: its click comes with the release.
  {
    const btn = act(second, 'back');
    btn.focus();
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    const n = shown().length;
    add('Při mezerníku');
    view.refresh();
    const still = shown().length === n;
    // The mouse pressed meanwhile: the key's release alone draws nothing.
    btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    btn.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
    await settle();
    eq('… nor under the mouse still pressed', [btn.isConnected, shown().length], [true, n]);
    btn.dispatchEvent(new Event('pointerup', { bubbles: true }));
    await settle();
    eq('#653 the space bar held: drawn after its release', [still, shown().length, document.activeElement === btn], [true, n + 1, true]);
  }
  // Never under a press: the button would be another one and its click lost.
  const b = act(second, 'del');
  b.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  add('Při stisku');
  view.refresh();
  eq('#653 a change while a button is pressed: not drawn under it', b.isConnected, true);
  b.dispatchEvent(new Event('pointerup', { bubbles: true }));
  await settle();
  eq('… drawn after the release', [b.isConnected, shown().includes('Při stisku')], [false, true]);
  // Nor while an item is dragged: its grip taken away would end the drag.
  const grip = li(second)!.querySelector<HTMLElement>('.stash-grip')!;
  const start = new Event('dragstart', { bubbles: true });
  Object.defineProperty(start, 'dataTransfer', { value: { setData: () => {} } });
  grip.dispatchEvent(start);
  add('Při tažení');
  view.refresh();
  eq('#653 a change while an item is dragged: not drawn', [grip.isConnected, shown().includes('Při tažení')], [true, false]);
  grip.dispatchEvent(new Event('dragend', { bubbles: true }));
  eq('… drawn after it', shown().includes('Při tažení'), true);
  outside.remove();
}

// ---- read-only: nothing changes
{
  const count = stashItems(p).length;
  ro = true;
  ed.selectRange('a1', 0, 4);
  view.take();
  view.omit('s2');
  eq('read-only: refused, the script and the stash as they are', [texts(), stashItems(p).length, said.filter((x) => x === 'jen pro čtení').length], [before, count, 2]);
  ro = false;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
