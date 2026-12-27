/**
 * „Udělat / Zrušit dvojitý“ in the UI (#350, D-170): a button in the editor's bar right after the element
 * types, the palette's command, the shortcut Ctrl/⌘+Shift+D (main.ts reads the key), an item of the script's
 * context menu and a topic of the help. What it changes and where is the editor's (dual.ts dualToggle); the
 * step is one of the editor's Zpět / Znovu (D-140).
 */
import { registerCommand } from './commands';
import { registerHelpTopic } from './helptopics';
import { DUAL_HINT } from './dual';
import type { MenuItem } from './contextmenu';

/** The shortcut as shown (tooltips, the palette, the menu). */
export const DUAL_KEYS = 'Ctrl+Shift+D';

export interface DualEditor {
  dualAction(): 'make' | 'break' | null;
  toggleDual(): boolean;
}

export interface DualView {
  /** The button as the caret / selection is now (after a caret move or an edit). */
  update(): void;
  /** Runs it at the caret (the shortcut, the palette). */
  run(): void;
  /** The context menu's item for the selection; nothing to do there = null. */
  menuItem(): MenuItem | null;
}

/** The button's words and hint for what it would do. */
export function dualLabel(action: 'make' | 'break' | null): { text: string; title: string } {
  if (action === 'break') return { text: 'Zrušit dvojitý', title: `Zrušit dvojitý dialog – repliky zase pod sebou (${DUAL_KEYS})` };
  if (action === 'make') return { text: 'Dvojitý dialog', title: `Udělat dvojitý dialog – dvě repliky vedle sebe (${DUAL_KEYS})` };
  return { text: 'Dvojitý dialog', title: `Dvojitý dialog (${DUAL_KEYS}): ${DUAL_HINT}` };
}

/**
 * Builds the button after `after` (the element types' group); `readOnly` = nothing can change.
 */
export function dualView(after: HTMLElement, editor: DualEditor, opts: { keepFocus: (el: HTMLElement) => void; readOnly: () => boolean }): DualView {
  const group = document.createElement('div');
  group.className = 'group';
  group.dataset.tool = after.dataset.tool ?? 'elements';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Dvojitý dialog');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn el-btn dual-btn';
  b.setAttribute('aria-keyshortcuts', 'Control+Shift+D Meta+Shift+D');
  opts.keepFocus(b);
  group.append(b);
  after.after(group);

  const run = () => {
    if (opts.readOnly()) return;
    editor.toggleDual();
    update();
  };
  let shown: 'make' | 'break' | null | undefined;
  const update = () => {
    const a = editor.dualAction();
    if (a === shown) return; // told after every key: the button is written to only when it changes (#708)
    shown = a;
    const l = dualLabel(a);
    if (b.textContent !== l.text) b.textContent = l.text;
    b.title = l.title;
    b.setAttribute('aria-label', l.title);
    b.setAttribute('aria-pressed', String(a === 'break'));
    b.setAttribute('aria-disabled', String(a === null));
  };
  // aria-disabled (not disabled): the tooltip says why it can't be used here.
  b.addEventListener('click', () => {
    if (editor.dualAction()) run();
  });
  update();

  registerCommand({
    id: 'dual.toggle',
    label: 'Dvojitý dialog – udělat / zrušit',
    group: 'Scénář',
    keys: DUAL_KEYS,
    keywords: 'dual dialogue dvojitý dialog vedle sebe dva sloupce souběžně ^',
    when: { script: true, write: true },
    enabled: () => editor.dualAction() !== null,
    run,
  });
  registerHelpTopic({
    id: 'dual',
    title: 'Dvojitý dialog',
    keywords: 'dual dialogue dvojitý dialog vedle sebe dva sloupce souběžně',
    lines: [
      `Dvě repliky, které zazní současně, dáte vedle sebe: kurzor do repliky a ${DUAL_KEYS} (nebo tlačítko Dvojitý dialog v liště) – spojí ji s replikou těsně před ní, jinak s tou za ní. Výběr přes dvě repliky spojí právě ty dvě.`,
      `Stejným příkazem dvojici zrušíte – repliky budou zase pod sebou. Zpět (Ctrl+Z) vrátí obojí.`,
      'Stránkování počítá dvojici jako jeden celek o výšce delšího sloupce; přes stranu se nedělí, pokud to nezapnete v Nastavení › Stránky.',
      'Fountain zapíše dvojici znakem ^ za jménem druhé postavy, Final Draft (.fdx) jako DualDialogue – obojí se při importu vrátí vedle sebe.',
    ],
  });

  return {
    update,
    run,
    menuItem() {
      const a = editor.dualAction();
      if (!a || opts.readOnly()) return null;
      return { label: a === 'break' ? 'Zrušit dvojitý dialog' : 'Udělat dvojitý dialog', hint: DUAL_KEYS, action: run };
    },
  };
}
