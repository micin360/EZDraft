// Highlight by the tags of cards (#257, D-143): a Bible character / place, a story value, a line with its
// further cards – which cards light, which links, why the others are dimmed, what the select offers.
import { beatsWithTag, setEntity, setExtraLine, setValue, tagHighlightChoices } from '../src/beattags';
import { dimReason, highlightSet } from '../src/beatscenes';
import { addLink } from '../src/links';
import { newBeat, removeLane } from '../src/story';
import { BibleEntity, emptyBoard } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const ent = (id: string, kind: BibleEntity['kind'], name: string): BibleEntity => ({ id, kind, name, description: '', category: '', aliases: [], images: [], updatedAt: 0 });
const BIBLE = [ent('anna', 'character', 'Anna'), ent('petr', 'character', 'Petr'), ent('byt', 'location', 'Byt'), ent('les', 'location', 'Les')];

const b = emptyBoard();
const A = newBeat(b, 'lane1', 1, { id: 'A' });
const B = newBeat(b, 'lane2', 5, { id: 'B' });
const C = newBeat(b, 'lane1', 9, { id: 'C' });
setEntity(b, 'A', 'anna', true);
setEntity(b, 'B', 'anna', true);
setEntity(b, 'B', 'byt', true);
setValue(b, 'A', '+');
setValue(b, 'C', '-');
setExtraLine(b, 'C', 'lane2', true);
const ids = (s: Set<string>) => [...s].sort();

eq('entity: the cards tagged with it', ids(beatsWithTag(b, { kind: 'entity', id: 'anna' })), ['A', 'B']);
eq('place: the cards tagged with it', ids(beatsWithTag(b, { kind: 'entity', id: 'byt' })), ['B']);
eq('value: the cards with that charge only', [ids(beatsWithTag(b, { kind: 'value', v: '+' })), ids(beatsWithTag(b, { kind: 'value', v: '+-' }))], [['A'], []]);
eq('line: main and further cards', ids(beatsWithTag(b, { kind: 'line', id: 'lane2' })), ['B', 'C']);
eq('a line or entity that is gone: no card', [ids(beatsWithTag(b, { kind: 'line', id: 'nope' })), ids(beatsWithTag(b, { kind: 'entity', id: 'nope' }))], [[], []]);

const ch = tagHighlightChoices(b, BIBLE);
eq('choices: characters and places on a card (Bible order), values used, lines with cards', [ch.characters.map((x) => x.id), ch.places.map((x) => x.id), ch.values, ch.lines.map((l) => l.id)], [['anna'], ['byt'], ['+', '-'], ['lane1', 'lane2']]);

// An entry whose kind changed in the Bible after tagging (now a prop): neither a character nor a place.
{
  const kinds = BIBLE.map((x) => (x.id === 'byt' ? { ...x, kind: 'prop' as BibleEntity['kind'] } : x));
  const c2 = tagHighlightChoices(b, kinds);
  eq('choices: an entry now of another kind is not offered', [c2.characters.map((x) => x.id), c2.places.map((x) => x.id)], [['anna'], []]);
}

// Links: lit when both cards are lit; an open setup with its lit card.
const l1 = addLink(b, 'A', 'B', 'cause')!;
const l2 = addLink(b, 'A', 'C', 'cause')!;
const l3 = addLink(b, 'B', undefined, 'setup')!;
const set = highlightSet(b, [], { kind: 'entity', id: 'anna' })!;
eq('highlightSet: cards and the links between lit cards (and an open setup)', [ids(set.ids), [...set.links].sort()], [['A', 'B'], [l1, l3].sort()]);
eq('… the link to an unlit card stays dim', set.links.has(l2), false);
eq('dimReason: a card without the tag', [dimReason(b, [], { kind: 'entity', id: 'anna' }, set, C), dimReason(b, [], { kind: 'entity', id: 'anna' }, set, A)], ['no-tag', '']);

// A line deleted into another: its further cards follow the target (alias, D-132).
removeLane(b, 'lane2', 'lane3');
eq('line deleted with a move: the target lights the cards that had it', ids(beatsWithTag(b, { kind: 'line', id: 'lane3' })), ['B', 'C']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
