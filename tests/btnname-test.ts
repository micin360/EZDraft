// Accessible name of a button = its visible text (WCAG 2.5.3, #130).
import { buttonName } from '../src/btnname';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

eq('words: the visible text is the name (no aria-label), the explanation goes to the tooltip', [buttonName('Vše', 'Zobrazit všechny kartičky (Shift+1)'), buttonName('+ Beat', 'Přidat beat'), buttonName('Začít ze šablony…', 'Šablony struktury')], [null, null, null]);
eq('numbers count as text (the zoom button adds its action itself, canvasview)', buttonName('100 %', 'Skutečná velikost 100 % (Shift+0)'), null);
eq('a decorative arrow is not part of the name', [buttonName('Struktura ▾', 'Šablony struktury (…)'), buttonName('▲ Výš'), buttonName('▼ Níž')], ['Struktura', 'Výš', 'Níž']);
eq('symbols only: named by the explanation', [buttonName('−', 'Oddálit (Ctrl+kolečko)'), buttonName('+', 'Přiblížit'), buttonName('?', 'Nápověda'), buttonName('×', 'Zavřít')], ['Oddálit (Ctrl+kolečko)', 'Přiblížit', 'Nápověda', 'Zavřít']);
eq('empty (an icon / colour swatch): the explanation; nothing given -> nothing', [buttonName('', 'Barva linky'), buttonName('')], ['Barva linky', null]);
eq('extra spaces are not a different name', [buttonName('  Vybrat ', 'x'), buttonName('Smazat  akt')], [null, 'Smazat akt']);
eq('Czech letters are words', buttonName('Účet', 'x'), null);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
