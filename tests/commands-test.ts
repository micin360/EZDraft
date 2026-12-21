// The command registry and the palette's search (#302): availability by workspace / script / read-only,
// menus and bars as commands, the shown shortcuts, the recent list, fuzzy search without diacritics.
// Never counts the shared list of commands (D-138) – only what these checks register themselves.
import { allCommands, availableCommands, displayKeys, getCommand, isAvailable, labelKey, menuCommands, parseRecent, pushRecent, RECENT_MAX, registerCommand, registerCommands, registerCommandSource, withKeys, type Command, type CommandContext } from '../src/commands';
import { keysFromText, buttonLabel } from '../src/barcommands';
import { searchCommands, searchHelp } from '../src/commandsearch';
import { helpTopics, registerHelpTopic, shortcutTopic } from '../src/helptopics';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const log: string[] = [];
const cmd = (id: string, label: string, more: Partial<Command> = {}): Command => ({ id, label, run: () => log.push(id), ...more });
const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({ view: 'editor', scriptOnScreen: true, readOnly: false, ...over });

// ---------------------------------------------------------------- availability
const shots = cmd('t.shot', 'Nový záběr (test)', { when: { views: ['shots'], write: true } });
const script = cmd('t.script', 'Typ prvku (test)', { when: { script: true } });
const guest = cmd('t.guest', 'Uložit (test)', { enabled: () => false });
const broken = cmd('t.broken', 'Rozbitý (test)', {
  enabled: () => {
    throw new Error('x');
  },
});
eq('a command limited to a workspace: only there', [isAvailable(shots, ctx()), isAvailable(shots, ctx({ view: 'shots' }))], [false, true]);
eq('a writing command: not in a read-only project', isAvailable(shots, ctx({ view: 'shots', readOnly: true })), false);
eq('a script command: only with the script on screen', [isAvailable(script, ctx()), isAvailable(script, ctx({ view: 'beats', scriptOnScreen: false }))], [true, false]);
eq('enabled() false / throwing: not offered', [isAvailable(guest, ctx()), isAvailable(broken, ctx())], [false, false]);

// ---------------------------------------------------------------- registry
registerCommands([shots, script, guest]);
registerCommand(cmd('t.script', 'Typ prvku (test) 2', { when: { script: true } }));
const mine = (list: Command[]) => list.map((c) => c.id).filter((id) => id.startsWith('t.'));
eq('registered once by id (the same id replaces)', mine(allCommands()), ['t.shot', 't.script', 't.guest']);
eq('the replacement is used', getCommand('t.script')?.label, 'Typ prvku (test) 2');
eq('available in the Editor: only the script one', mine(availableCommands(ctx())), ['t.script']);

// Menus as commands (Soubor ▾): submenus flattened, disabled items and separators out, the hint = shortcut.
const menu = [
  { label: 'Nový projekt…', hint: 'Ctrl+N', action: () => log.push('new') },
  { label: '', separator: true },
  { label: 'Uložit (test)', disabled: true, action: () => log.push('save') },
  { label: 'Exportovat', submenu: [{ label: 'Fountain (.fountain)…', action: () => log.push('fountain') }, { label: 'Nic', disabled: true, action: () => {} }] },
  { label: 'Bez akce' },
];
const fromMenu = menuCommands(menu, 'Soubor');
eq('menu items as commands', fromMenu.map((c) => [c.label, c.group, c.keys ?? null]), [
  ['Nový projekt…', 'Soubor', 'Ctrl+N'],
  ['Fountain (.fountain)…', 'Soubor › Exportovat', null],
]);
eq('menu command ids are stable paths', fromMenu.map((c) => c.id), ['menu:soubor/novy projekt', 'menu:soubor/exportovat/fountain (.fountain)']);
fromMenu[1].run();
eq('running a menu command runs its action', log.at(-1), 'fountain');

// Sources: added each time; an id or a name already registered shows once; a failing source adds nothing.
registerCommandSource(() => [cmd('t.src', 'Ze zdroje (test)'), cmd('t.src2', 'typ prvku (TEST) 2'), cmd('t.shot', 'Jiný název')]);
registerCommandSource(() => {
  throw new Error('not built yet');
});
eq('source commands: duplicates by id / name left out', mine(allCommands()), ['t.shot', 't.script', 't.guest', 't.src']);
eq('getCommand finds a source command', getCommand('t.src')?.label, 'Ze zdroje (test)');

// ---------------------------------------------------------------- shown shortcuts
eq('labelKey: no diacritics, case or trailing …', labelKey('  Uložit  na DISK…'), 'ulozit na disk');
eq('keys on Windows / Linux as written', displayKeys('Ctrl+Shift+K', false), 'Ctrl+Shift+K');
eq('keys on a Mac: ⌘ and ⌥', [displayKeys('Ctrl+Shift+K', true), displayKeys('Alt+3', true), displayKeys('Ctrl/⌘+K', true), displayKeys('F2', true)], ['⌘+Shift+K', '⌥+3', '⌘+K', 'F2']);
eq('a tooltip gets the keys once', [withKeys('Panel scén', 'Ctrl+\\'), withKeys('Zpět (Ctrl+Z)', 'Ctrl+Z'), withKeys('Statistiky', undefined)], ['Panel scén (Ctrl+\\)', 'Zpět (Ctrl+Z)', 'Statistiky']);
eq('keys from a tooltip', [
  keysFromText('Nová poznámka (Ctrl+Enter)'),
  keysFromText('Barvy záhlaví scén a postav (Zvýraznit postavy: Ctrl+Shift+H)'),
  keysFromText('Kontrola scénáře (F8 / Shift+F8: další)'),
  keysFromText('Smazat (Alt+Delete)'),
  keysFromText('Sides pro herce (PDF)'),
  keysFromText('Bez závorky'),
  keysFromText('Posunout (Alt+↑ / Alt+↓)'),
], ['Ctrl+Enter', 'Ctrl+Shift+H', undefined, 'Alt+Delete', undefined, undefined, 'Alt+↑ / Alt+↓']);
eq('a function key alone', keysFromText('Přejmenovat (F2)'), 'F2');
eq('a button label: its words, else its name, without keys and ▾', [
  buttonLabel('Struktura ▾', null, null),
  buttonLabel('+', 'Nová kartička (Ctrl+Enter)', null),
  buttonLabel('', null, 'Hledat (Ctrl+F)'),
], ['Struktura', 'Nová kartička', 'Hledat']);

// ---------------------------------------------------------------- recent (device preference)
let r: string[] = [];
for (const id of ['a', 'b', 'c', 'a']) r = pushRecent(r, id);
eq('recent: newest first, once', r, ['a', 'c', 'b']);
for (let i = 0; i < RECENT_MAX + 3; i++) r = pushRecent(r, `x${i}`);
eq('recent: at most RECENT_MAX, the newest kept', [r.length, r[0]], [RECENT_MAX, `x${RECENT_MAX + 2}`]);
eq('recent parsed: strings only; anything else none', [parseRecent('["a",1,"",null,"b"]'), parseRecent('{"a":1}'), parseRecent('nonsense')], [['a', 'b'], undefined, undefined]);

// ---------------------------------------------------------------- search
const list: Command[] = [
  cmd('save', 'Uložit', { group: 'Soubor', keys: 'Ctrl+S' }),
  cmd('saveAs', 'Uložit na lokální disk…', { group: 'Soubor', keys: 'Ctrl+Shift+S', keywords: 'uložit jako' }),
  cmd('open', 'Otevřít…', { group: 'Soubor', keys: 'Ctrl+O' }),
  cmd('shot', 'Nový záběr', { group: 'Záběry' }),
  cmd('beats', 'Přejít na pracoviště Beat Board', { group: 'Pracoviště', keys: 'Alt+3' }),
  cmd('undo', 'Zpět', { group: 'Úpravy', keywords: 'undo vrátit' }),
];
const ids = (cs: Command[]) => cs.map((c) => c.id);
eq('without diacritics: „ulozit“ finds Uložit first', ids(searchCommands(list, 'ulozit')).slice(0, 2), ['save', 'saveAs']);
eq('case and diacritics never matter', ids(searchCommands(list, 'ZÁBĚR'))[0], 'shot');
eq('fuzzy: a typo still finds it', ids(searchCommands(list, 'otevrit'))[0], 'open');
eq('by keywords: „undo“', ids(searchCommands(list, 'undo'))[0], 'undo');
eq('by a word inside: „beat“', ids(searchCommands(list, 'beat'))[0], 'beats');
eq('nothing for nonsense', searchCommands(list, 'qxzqxz'), []);
eq('empty query: recent first (newest first), then the rest in order', ids(searchCommands(list, '', ['undo', 'open'])), ['undo', 'open', 'save', 'saveAs', 'shot', 'beats']);
eq('a recent one goes up among the found', ids(searchCommands(list, 'ulozit', ['saveAs']))[0], 'saveAs');
eq('a recent id no longer offered is skipped', ids(searchCommands(list, '', ['gone', 'shot']))[0], 'shot');

// ---------------------------------------------------------------- help
const topics = helpTopics(list, false);
eq('help: the shortcuts topic first, built from the commands', [topics[0].id, topics[0].lines.includes('Ctrl+Shift+S – Uložit na lokální disk (Soubor)')], ['shortcuts', true]);
eq('help: only commands with keys are listed', shortcutTopic(list, false).lines.some((l) => l.includes('Nový záběr')), false);
eq('help on a Mac: ⌘ in the shortcuts', shortcutTopic(list, true).lines.includes('⌘+S – Uložit (Soubor)'), true);
eq('help search: „zkratky“ finds the shortcuts', searchHelp(topics, 'zkratky')[0]?.id, 'shortcuts');
eq('help search: „paleta“ finds the palette topic', searchHelp(topics, 'paleta')[0]?.id, 'palette');
eq('help search: by text („citaci“)', searchHelp(topics, 'citaci').some((t) => t.id === 'notes'), true);
registerHelpTopic({ id: 't.help', title: 'Sprinty (test)', lines: ['Psací sprint'] });
eq('a module adds a help topic in one line', searchHelp(helpTopics(list, false), 'sprinty')[0]?.id, 't.help');
eq('help: an empty query lists every topic', searchHelp(topics, '').length, topics.length);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
