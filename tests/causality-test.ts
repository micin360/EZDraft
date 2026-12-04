import { looksLikeCausality, parseCausality } from '../src/causality';
import { getScenes } from '../src/scenes';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// A small Causality-shaped file: a preamble snippet, two scenes and one unlinked version.
const cau = {
  formatVersion: 33,
  objects: {
    snippets: {
      pre: { content: '<p class="action">Předtitulní akce &amp; titulek.</p>' },
      s1: {
        sceneIntExt: 'INT',
        sceneLocation: 'KAVÁRNA',
        sceneTime: 'DAY',
        content:
          '<p class="action">Petr sedí u okna.</p>' +
          '<p class="character">PETR</p>' +
          '<p class="dialogue">Ahoj &quot;světe&quot;.</p>' +
          '<p class="parenthetical">(pro sebe)</p>' +
          '<p class="transition">STŘIH NA:</p>',
      },
      s2: {
        sceneIntExt: 'EXT',
        sceneLocation: 'ULICE',
        sceneTime: 'NIGHT',
        content: '<p class="action">Jana jde.</p>',
      },
      ver: {
        sceneIntExt: 'EXT',
        sceneLocation: 'NÁBŘEŽÍ',
        sceneTime: 'NIGHT',
        versionName: 'verze 2',
        content: '<p class="action">Tahle verze se nemá načíst.</p>',
      },
    },
    beatObjects: {
      bpre: { name: 'Předtitulky' },
      b1: { name: 'Kavárna', synopsis: 'Petr čeká na Janu.' },
      b2: { name: 'Ulice', synopsis: 'Jana odchází.' },
    },
  },
  objectLinks: {
    'BeatObject.timeslice': [
      { id1: 'bpre', id2: 't0' },
      { id1: 'b1', id2: 't1' },
      { id1: 'b2', id2: 't2' },
    ],
    'BeatObject.activeSnippet': [
      { id1: 'bpre', id2: 'pre' },
      { id1: 'b1', id2: 's1' },
      { id1: 'b2', id2: 's2' },
    ],
  },
  orderLinks: {
    // Deliberately not the object order: the timeline chain decides.
    timeslices: [
      { id1: 't0', id2: 't1' },
      { id1: 't1', id2: 't2' },
    ],
  },
};

{
  eq('looks like Causality by extension', looksLikeCausality('film.cau', 'x'), true);
  eq('looks like Causality by content', looksLikeCausality('film.txt', JSON.stringify(cau)), true);
  eq('a normal JSON project is not Causality', looksLikeCausality('film.json', '{"format":"aidraft","blocks":[]}'), false);
}

{
  const { meta, blocks } = parseCausality(JSON.stringify(cau));
  eq('no title page metadata', meta, {});
  eq(
    'blocks in timeline order, unlinked version skipped',
    blocks.map((b) => [b.type, b.text]),
    [
      ['action', 'Předtitulní akce & titulek.'],
      ['scene', 'INT. KAVÁRNA - DAY'],
      ['action', 'Petr sedí u okna.'],
      ['character', 'PETR'],
      ['dialogue', 'Ahoj "světe".'],
      ['parenthetical', '(pro sebe)'],
      ['transition', 'STŘIH NA:'],
      ['scene', 'EXT. ULICE - NIGHT'],
      ['action', 'Jana jde.'],
    ],
  );
  eq('scene synopsis from the beat', blocks[1].synopsis, 'Petr čeká na Janu.');
  eq('second scene synopsis', blocks[7].synopsis, 'Jana odchází.');
  eq('scenes found by the editor', getScenes(blocks).map((s) => s.heading), ['INT. KAVÁRNA - DAY', 'EXT. ULICE - NIGHT']);
}

// Without usable order links the stored order is kept (no screenplay is lost).
{
  const fallback = {
    objects: {
      snippets: {
        b: { sceneIntExt: 'EXT', sceneLocation: 'B', content: '<p class="action">B</p>' },
        a: { sceneIntExt: 'INT', sceneLocation: 'A', content: '<p class="action">A</p>' },
      },
    },
  };
  const { blocks } = parseCausality(JSON.stringify(fallback));
  eq('fallback order', blocks.filter((b) => b.type === 'scene').map((b) => b.text), ['EXT. B', 'INT. A']);
}

// Plain-text snippet content (no <p> tags) still becomes action; a script with no heading gets one.
{
  const plain = {
    objects: {
      snippets: {
        x: { content: 'Jen text bez odstavců.\nDruhý řádek.' },
      },
    },
  };
  const { blocks } = parseCausality(JSON.stringify(plain));
  eq('plain text is action', blocks.map((b) => [b.type, b.text]), [
    ['scene', ''],
    ['action', 'Jen text bez odstavců.\nDruhý řádek.'],
  ]);
}

// Invalid input is rejected with a readable message.
{
  let message = '';
  try {
    parseCausality('{"formatVersion":33}');
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  eq('missing snippets throws', message.includes('snippets'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
