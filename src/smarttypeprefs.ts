/**
 * Smart typing's preferences (#299): two toggles of this device (Nastavení › Psaní scénáře, Soubor ›
 * Psaní scénáře), on by default; the quotes and the dash follow the script's language.
 */
import type { MenuItem } from './contextmenu';
import { registerCommand } from './commands';
import { getSetting, setSetting } from './settings';
import type { ScriptLang, SmartOptions } from './smarttype';
import { scriptLang } from './scriptlang';
import type { Project } from './types';

/** What the editor applies to the next typed character; null = both off. */
export function smartTypingOptions(lang: ScriptLang): SmartOptions | null {
  const capitalize = getSetting('autoCapitalize') === 'on';
  const punctuation = getSetting('smartPunctuation') === 'on';
  return capitalize || punctuation ? { capitalize, punctuation, lang } : null;
}

/** The options for a project: the quotes and the dash by the script's language (`meta.lang`, #303, D-154). */
export function smartTypingFor(project: Pick<Project, 'meta'>): SmartOptions | null {
  return smartTypingOptions(scriptLang(project));
}

const TOGGLES = [
  ['autoCapitalize', 'automatická velká písmena', 'Automatická velká písmena jsou'],
  ['smartPunctuation', 'typografické uvozovky a pomlčky', 'Typografické uvozovky a pomlčky jsou'],
] as const;

type Toggle = (typeof TOGGLES)[number];

/** „Zapnout …“ / „Vypnout …“ by the stored value. */
const toggleLabel = ([key, what]: Toggle) => `${getSetting(key) === 'on' ? 'Vypnout' : 'Zapnout'} ${what}`;

function toggle([key, , said]: Toggle, say: (msg: string) => void) {
  const on = getSetting(key) === 'on';
  const stored = setSetting(key, on ? 'off' : 'on');
  say(`${said} ${on ? 'vypnuté' : 'zapnuté'} (platí pro nově psaný text).${stored ? '' : ' Nastavení se nepodařilo uložit – platí do zavření aplikace.'}`);
}

/** The toggles as menu commands; `say` tells what the toggle did (and that it isn't stored, if so). */
export function smartTypingMenu(say: (msg: string) => void): MenuItem[] {
  return TOGGLES.map((t) => ({ label: toggleLabel(t), action: () => toggle(t, say) }));
}

/**
 * The toggles in the command palette (#302, D-151) under stable ids; the name follows the state like the
 * menu's, so the same item of Soubor › Psaní scénáře isn't listed twice. No shortcut.
 */
export function registerSmartTypingCommands(say: (msg: string) => void): void {
  for (const t of TOGGLES) {
    registerCommand({
      id: `typing.${t[0]}`,
      get label() {
        return toggleLabel(t);
      },
      group: 'Soubor › Psaní scénáře',
      keywords: t[0] === 'autoCapitalize' ? 'velké písmeno věty autocapitalize kapitálky' : 'uvozovky pomlčka apostrof typografie smart quotes dash',
      run: () => toggle(t, say),
    });
  }
}
