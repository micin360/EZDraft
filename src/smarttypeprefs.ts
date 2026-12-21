/**
 * Smart typing's preferences (#299): two toggles of this device (Nastavení › Psaní scénáře, Soubor ›
 * Psaní scénáře), on by default; the quotes and the dash follow the script's language.
 */
import type { MenuItem } from './contextmenu';
import { getSetting, setSetting } from './settings';
import type { ScriptLang, SmartOptions } from './smarttype';

/** What the editor applies to the next typed character; null = both off. */
export function smartTypingOptions(lang: ScriptLang): SmartOptions | null {
  const capitalize = getSetting('autoCapitalize') === 'on';
  const punctuation = getSetting('smartPunctuation') === 'on';
  return capitalize || punctuation ? { capitalize, punctuation, lang } : null;
}

const TOGGLES = [
  ['autoCapitalize', 'automatická velká písmena', 'Automatická velká písmena jsou'],
  ['smartPunctuation', 'typografické uvozovky a pomlčky', 'Typografické uvozovky a pomlčky jsou'],
] as const;

/** The toggles as menu commands; `say` tells what the toggle did (and that it isn't stored, if so). */
export function smartTypingMenu(say: (msg: string) => void): MenuItem[] {
  return TOGGLES.map(([key, what, said]) => {
    const on = getSetting(key) === 'on';
    return {
      label: `${on ? 'Vypnout' : 'Zapnout'} ${what}`,
      action: () => {
        const stored = setSetting(key, on ? 'off' : 'on');
        say(`${said} ${on ? 'vypnuté' : 'zapnuté'} (platí pro nově psaný text).${stored ? '' : ' Nastavení se nepodařilo uložit – platí do zavření aplikace.'}`);
      },
    };
  });
}
