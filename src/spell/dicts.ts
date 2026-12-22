/**
 * The bundled dictionaries (#303) – the ONE place to swap or leave out a dictionary. Each is a separate
 * data file emitted next to the app (never inside the JS bundle), loaded by the spelling worker only when a
 * script in that language is checked. A language set to null here has no bundled dictionary: its script
 * falls back to the system spell check of the WebView.
 *
 * - cs: wooorm/dictionaries `dictionary-cs` 4.0.0 – Hunspell cs_CZ (LibreOffice; Miroslav Pošta 2021, after
 *   the Ispell dictionary of Petr Kolář et al.), **GPL-2.0** – a separate, exchangeable data file with its
 *   licence (`csLicense`). Licence to be confirmed by the owner before a public release (#303).
 * - en: wooorm/dictionaries `dictionary-en` 4.0.0 – Hunspell en_US (SCOWL), MIT AND BSD.
 *
 * The checker itself: spellbook.wasm (spell-wasm/, helix-editor/spellbook 0.4.2, MPL-2.0).
 */
import type { ScriptLang } from '../scriptlang';
import wasm from './spellbook.wasm?url&no-inline';
import csAff from '../../node_modules/dictionary-cs/index.aff?url&no-inline';
import csDic from '../../node_modules/dictionary-cs/index.dic?url&no-inline';
import csLicense from '../../node_modules/dictionary-cs/license?url&no-inline';
import enAff from '../../node_modules/dictionary-en/index.aff?url&no-inline';
import enDic from '../../node_modules/dictionary-en/index.dic?url&no-inline';
import enLicense from '../../node_modules/dictionary-en/license?url&no-inline';

export interface DictFiles {
  aff: string;
  dic: string;
  /** The dictionary's licence and authors (shipped with it). */
  license: string;
}

export const DICTS: Record<ScriptLang, DictFiles | null> = {
  cs: { aff: csAff, dic: csDic, license: csLicense },
  en: { aff: enAff, dic: enDic, license: enLicense },
};

export const SPELL_WASM: string = wasm;
