// Smart typing (#299): the first letter of a sentence capitalised, straight quotes and `--` replaced
// with typographic ones by the script's language – the pure rules of one typed character.
import { MARKS, sentenceStart, smartType, type SmartOptions } from '../src/smarttype';
import type { ElementType } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const ALL: SmartOptions = { capitalize: true, punctuation: true, lang: 'cs' };
const EN: SmartOptions = { ...ALL, lang: 'en' };

/** Types `text` character by character as the editor does (each replacement applied) and returns the result. */
function typed(text: string, o: SmartOptions = ALL, type: ElementType = 'action', start = ''): string {
  let s = start;
  for (const ch of text) {
    const r = smartType(s, ch, type, o);
    s = r ? s.slice(0, r.from) + r.text : s + ch;
  }
  return s;
}

// ---------------------------------------------------------------- capitals
eq('the start of an action', typed('petr sedí.'), 'Petr sedí.');
eq('the start of a dialogue', typed('ahoj.', ALL, 'dialogue'), 'Ahoj.');
eq('after . ! ? and a space', typed('ano. ne! proč? tak'), 'Ano. Ne! Proč? Tak');
eq('Czech letters', typed('šel. čekal. žil.'), 'Šel. Čekal. Žil.');
eq('after a closing quote and bracket', sentenceStart('„Ano.“ ') && sentenceStart('(Ne.) '), true);
eq('after an opening quote / bracket at the start', typed('„ahoj') + ' ' + typed('(ano'), '„Ahoj (Ano');
eq('not inside a word or after a comma', typed('ahoj, jak'), 'Ahoj, jak');
eq('not after a full stop without a space (2.5, www.cz)', typed('a 2.5 a www.cz'), 'A 2.5 a www.cz');
eq('not after an ellipsis', [typed('já... nevím'), typed('já… nevím')], ['Já... nevím', 'Já… nevím']);
eq('not after an abbreviation', [typed('např. pes'), typed('mr. smith'), typed('dr. no')], ['Např. pes', 'Mr. smith', 'Dr. no']);
eq('not after an initial or an ordinal', [typed('j. novák'), typed('1. května')], ['J. novák', '1. května']);
eq('not after a Roman ordinal', [typed('za karla IV. se'), typed('XX. století')], ['Za karla IV. se', 'XX. století']);
eq('not after more abbreviations', [typed('vč. daně'), typed('tzn. ne'), typed('firma s.r.o. a'), typed('at 5 p.m. she', EN)], ['Vč. daně', 'Tzn. ne', 'Firma s.r.o. a', 'At 5 p.m. she']);
eq('not after a quoted question / exclamation', [typed('"jdeš?" zeptal se'), typed('"stop!" she said', EN)], ['\u201EJde\u0161?\u201C zeptal se', '\u201CStop!\u201D she said']);
eq('after a quoted full stop yes, after ?! without a quote yes', [typed('"ano." pak'), typed('proč?! no')], ['\u201EAno.\u201C Pak', 'Proč?! No']);
eq('not in headings, characters, transitions, parentheticals', (['scene', 'character', 'transition', 'parenthetical'] as ElementType[]).map((t) => typed('a', ALL, t)), ['a', 'a', 'a', 'a']);
eq('a capital typed stays', smartType('', 'A', 'action', ALL), null);
eq('a soft line break alone is not a sentence end', typed('a\nb'), 'A\nb');
eq('after a line ending a sentence', typed('ano.\nb'), 'Ano.\nB');
eq('off: nothing capitalised', typed('ahoj. ano', { ...ALL, capitalize: false }), 'ahoj. ano');

// ---------------------------------------------------------------- quotes and the dash (Czech)
const cs = MARKS.cs;
eq('Czech double quotes „ “', typed('Řekl "ano" a "ne".'), `Řekl ${cs.open}ano${cs.close} a ${cs.open}ne${cs.close}.`);
eq('Czech single quotes ‚ ‘', typed("Řekl 'ano'."), `Řekl ${cs.sopen}ano${cs.sclose}.`);
eq('a quote at the start opens, in brackets too', [typed('"Ano"'), typed('("ano")')], [`${cs.open}Ano${cs.close}`, `(${cs.open}Ano${cs.close})`]);
eq('nested: „…‚…‘…“', typed(`"Řekl 'ne' a odešel."`), `${cs.open}Řekl ${cs.sopen}ne${cs.sclose} a odešel.${cs.close}`);
eq('an apostrophe inside a word', typed("rock'n'roll"), 'Rock\u2019n\u2019roll');
eq('-- -> en dash in Czech', typed('Petr -- Jana'), 'Petr \u2013 Jana');
eq('one replacement only, --- stays a dash and a hyphen', typed('a---b'), 'A\u2013-b');
eq('a single hyphen stays', typed('černo-bílý'), 'Černo-bílý');
eq('the dash replaces both hyphens (from = the first)', smartType('a -', '-', 'action', ALL), { from: 2, text: '\u2013' });
eq('the dash in headings too', typed('INT. BYT -- DEN', ALL, 'scene'), 'INT. BYT \u2013 DEN');
eq('names keep straight quotes (a heading, a character): they match the names typed before', [typed('EXT. BAR "U KOCOURA"', ALL, 'scene'), typed("O'BRIEN", ALL, 'character')], ['EXT. BAR "U KOCOURA"', "O'BRIEN"]);
eq('a transition and a parenthetical get them', [typed('"STŘIH"', ALL, 'transition'), typed("(o'neill)", EN, 'parenthetical')], [`${cs.open}STŘIH${cs.close}`, '(o\u2019neill)']);
eq('a hyphen after an old -- (typed before) stays', smartType('a --', '-', 'action', ALL), null);
eq('off: straight quotes stay', typed('"a" -- b', { ...ALL, punctuation: false }), '"A" -- b');

// ---------------------------------------------------------------- English
eq('English “ ” and ‘ ’', typed(`He said "yes" and 'no'.`, EN), 'He said \u201Cyes\u201D and \u2018no\u2019.');
eq('English apostrophe', typed("don't", EN), 'Don\u2019t');
eq('-- -> em dash in English', typed('wait--what', EN), 'Wait\u2014what');
eq('English capitals', typed('yes. no', EN), 'Yes. No');

// ---------------------------------------------------------------- what is never changed
eq('more than one character (an IME, a word from autocorrect) stays', smartType('', 'ab', 'action', ALL), null);
eq('typing in the middle uses only the text before the caret', smartType('Ahoj. ', 'a', 'action', ALL), { from: 6, text: 'A' });

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
