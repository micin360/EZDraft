// One line per try in souhrn.txt: OK | krok | pokus | text. OK('1 mys', 2, ok, 'co se namerilo')
import { appendFileSync } from 'node:fs';
export const zapis = (krok, pokus, ok, text) => { const l = `${ok === null ? 'POZN' : ok ? 'OK' : 'CHYBA'} | ${krok} | ${pokus} | ${String(text).replace(/\s+/g, ' ')}`; console.log(l); appendFileSync(process.env.OUT + '/souhrn.txt', l + '\n'); };
