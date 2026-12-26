/**
 * The help the command palette searches (#302) when no command matches: short topics written here, and
 * „Klávesové zkratky“ built from the command registry (every registered shortcut, always current).
 * Other modules add a topic in one line: `registerHelpTopic({ id, title, lines })`.
 */
import { displayKeys, type Command } from './commands';
import type { HelpTopic } from './commandsearch';

const TOPICS: HelpTopic[] = [
  {
    id: 'palette',
    title: 'Paleta příkazů',
    keywords: 'command palette hledat příkaz ctrl k',
    lines: [
      'Ctrl+K nebo tlačítko s lupou v horní liště otevře paletu příkazů.',
      'Pište část názvu příkazu – na diakritice ani velikosti písmen nezáleží („ulozit“ najde „Uložit“).',
      'Šipky vybírají, Enter příkaz spustí, Esc paletu zavře a vrátí vás, kde jste byli.',
      'Naposledy použité příkazy jsou nahoře; pamatuje si je jen toto zařízení.',
      'Nabízí se jen příkazy, které jdou v daném pracovišti použít (v projektu jen pro čtení ne ty, které ho upravují).',
      'Když žádný příkaz neodpovídá, Enter prohledá tuto nápovědu.',
    ],
  },
  {
    id: 'workspaces',
    title: 'Pracoviště',
    keywords: 'editor nástěnka beat board bible natáčení rozpočet export záběry rešerše přepnout',
    lines: [
      'Alt+1 až Alt+9 přepíná pracoviště: Editor, Nástěnka, Beat Board, Bible, Natáčení, Rozpočet, Export, Záběry, Rešerše.',
      'Ctrl+E střídá Editor → Nástěnka → Beat Board.',
      'Ctrl+\\ otevře nebo zavře panel scén.',
    ],
  },
  {
    id: 'writing',
    title: 'Psaní scénáře',
    keywords: 'typ prvku scéna akce postava dialog poznámka přechod tab enter',
    lines: [
      'Ctrl+1 až Ctrl+6 nastaví typ prvku na řádku s kurzorem (pořadí jako tlačítka v liště).',
      'Tab / Shift+Tab mění typ prvku dokola; Enter začne nový prvek, Shift+Enter nový řádek v témže prvku.',
      'Ctrl+Z vrátí poslední úpravu, Ctrl+Shift+Z nebo Ctrl+Y ji zopakuje.',
      'Ctrl+= / Ctrl+− přiblíží nebo oddálí stránku.',
    ],
  },
  {
    id: 'notes',
    title: 'Poznámky, citace a kontrola',
    keywords: 'scriptnotes poznámka komentář citace zdroj kontrola chyby f8',
    lines: [
      'Ctrl+Shift+M přidá ScriptNote k označenému textu; tlačítko ScriptNotes otevře panel poznámek.',
      'Ctrl+Shift+K vloží citaci zdroje z Rešerše k označenému textu – ve scénáři i v popisu kartičky Beat Boardu a položky Bible (tam také psaním „[@“).',
      'F8 / Shift+F8 přejde na další / předchozí problém Kontroly scénáře.',
      'Ctrl+Shift+H zapne nebo vypne zvýraznění postav.',
    ],
  },
  {
    id: 'revisions',
    title: 'Revize a zamčené strany',
    keywords: 'revize barvy hvězdička revidované zamknout strany 12a produkce',
    lines: [
      'Tlačítko Revize otevře revizní režim, seznam revizí a pořadí barev (Bílá → Modrá → Růžová → Žlutá → Zelená → Zlatá → Béžová → Lososová → Třešňová).',
      'Ctrl+Shift+U označí vybraný text (bez výběru celý řádek) jako revidovaný v aktuální revizi; Zrušit označení revize je v nabídce pravého tlačítka a v paletě Ctrl+K.',
      'Soubor › Stránky › Zamknout strany zafixuje čísla stran: nový text přeteče na strany 12A, 12B …, číslo vypuštěné strany se připojí k předchozí straně (smazaná strana 12 → 11–12).',
    ],
  },
  {
    id: 'translation',
    title: 'Překlad',
    keywords: 'překlad jazyk pravopis kontrola slovník translation',
    lines: [
      'Pole překladu kontroluje pravopis kontrola systému zařízení. Ta kontroluje jen v jednom jazyce – v jazyce zařízení (jazyk zobrazení systému), ať je text v jakémkoli jazyce. Proto se pole kontrolují jen u překladu do jazyka zařízení; u jiného jazyka (např. angličtina na českém zařízení) je kontrola vypnutá a pracoviště Překlad to řekne nad poli (česká kontrola nad cizím textem by označila i správná slova).',
      'Přibalené slovníky aplikace (čeština, angličtina) kontrolují jen scénář v Editoru (Soubor › Pravopis); kde vlastní kontrola neběží, podtrhává scénář kontrola zařízení – také jen v jazyce zařízení.',
    ],
  },
  {
    id: 'saving',
    title: 'Ukládání a projekty',
    keywords: 'uložit otevřít nový projekt verze přejmenovat záloha import fountain',
    lines: [
      'Ctrl+S uloží projekt, Ctrl+Shift+S ho uloží jako nový soubor na disk.',
      'Ctrl+O otevře projekt, Ctrl+N založí nový, F2 přejmenuje otevřený projekt (sdílený projekt kolegy jen jeho správce).',
      'Ve Fountainu se vystředěný řádek (>text<) načte jako Nový akt, když jmenuje akt (AKT 2, END OF ACT ONE …); jinak jako Akce bez zarovnání na střed.',
      'Starší stavy projektu najdete v Soubor ▾ → Verze projektu…',
      'Ctrl+P vytiskne nebo uloží do PDF to, co je na obrazovce (scénář, plán, rozpočet, záběry, rešerši, osnovu).',
    ],
  },
  {
    id: 'canvas',
    title: 'Beat Board a plátno',
    keywords: 'kartička plátno vazba časová osa lasso',
    lines: [
      'Ovládání plátna myší, dotykem, perem a klávesami popisuje tlačítko „?“ v liště plátna (na úzkém okně v nabídce Více ▾).',
      'Ctrl+Z / Ctrl+Shift+Z vrací úpravy Beat Boardu v jeho vlastní historii.',
    ],
  },
];

const extra = new Map<string, HelpTopic>();

/** Adds (or replaces, by id) a help topic. */
export function registerHelpTopic(t: HelpTopic): void {
  extra.set(t.id, t);
}

/** „Klávesové zkratky“: every command with a shortcut, by its group, as shown on this platform. */
export function shortcutTopic(cmds: readonly Command[], mac: boolean): HelpTopic {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const c of cmds) {
    if (!c.keys) continue;
    const line = `${displayKeys(c.keys, mac)} – ${c.label.replace(/…$/u, '')}${c.group ? ` (${c.group})` : ''}`;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  return { id: 'shortcuts', title: 'Klávesové zkratky', keywords: 'zkratky klávesy klávesnice shortcuts', lines };
}

/** All help topics: the shortcuts first, then the written ones, then those other modules added (⌘ / ⌥ on a Mac). */
export function helpTopics(cmds: readonly Command[], mac: boolean): HelpTopic[] {
  const own = [...TOPICS, ...extra.values()].map((t) => (mac ? { ...t, lines: t.lines.map((l) => displayKeys(l, true)) } : t));
  return [shortcutTopic(cmds, mac), ...own];
}
