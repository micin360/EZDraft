import { Block, ElementType, uid } from './types';

const SAMPLE: [ElementType, string, string?, string?][] = [
  ['scene', 'INT. KAVÁRNA U MOSTU - DEN', 'Petr čeká na Janu, která má zpoždění. Napětí mezi nimi.', 'a'],
  ['action', 'Malá kavárna plná ranních hostů. U okna sedí PETR (35) a nervózně míchá kávu, která už dávno vychladla.'],
  ['character', 'Petr'],
  ['parenthetical', '(pro sebe)'],
  ['dialogue', 'Ještě pět minut. Pak jdu.'],
  ['action', 'Zvonek nad dveřmi cinkne. Vejde JANA (33), promočená deštěm.'],
  ['character', 'Jana'],
  ['dialogue', 'Promiň. Tramvaj stála snad na každém rohu.'],
  ['character', 'Petr'],
  ['dialogue', 'Hlavně že jsi tady.'],
  ['transition', 'STŘIH NA:'],
  ['scene', 'EXT. NÁBŘEŽÍ - NOC', 'Jana Petrovi prozradí, že odjíždí.', 'b'],
  ['action', 'Petr a Jana kráčejí podél řeky. Světla mostu se odrážejí na hladině.'],
  ['character', 'Jana'],
  ['dialogue', 'Musím ti něco říct. Odjíždím.'],
  ['character', 'Petr'],
  ['parenthetical', '(zastaví se)'],
  ['dialogue', 'Kam?'],
];

export function sampleBlocks(): Block[] {
  return SAMPLE.map(([type, text, synopsis, color]) => {
    const b: Block = { id: uid(), type, text };
    if (synopsis) b.synopsis = synopsis;
    if (color) b.color = color;
    return b;
  });
}
