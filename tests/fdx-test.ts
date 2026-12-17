// Final Draft XML (#177, D-122): mapping, title page, scene numbers, round trip, the safe XML reader
// (no DTD / entities, limits, malformed files), export escaping.
import { FDX_LIMITS, FdxError, importNote, looksLikeFdx, parseFdx, parseXml, toFdx, xmlText } from '../src/fdx';
import { sceneLabels } from '../src/scenes';
import { emptyMeta, normalizeProject, newProject, type Block } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const throws = (name: string, f: () => unknown, part: string) => {
  try {
    f();
    eq(name, 'no error', part);
  } catch (e) {
    eq(name, e instanceof FdxError && (e as Error).message.includes(part) ? part : String(e), part);
  }
};
const shape = (bs: Block[]) => bs.map((b) => [b.type, b.text]);

const SAMPLE = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <Content>
    <Paragraph Number="1" Type="Scene Heading">
      <SceneProperties Length="1/8" Page="1" Title="">
        <Summary><Paragraph><Text>Petr čeká.</Text></Paragraph></Summary>
      </SceneProperties>
      <Text>INT. KAVÁRNA - DEN</Text>
    </Paragraph>
    <Paragraph Type="Action"><Text>Petr </Text><Text AdornmentStyle="0" Style="Bold">sedí</Text><Text> u okna.</Text></Paragraph>
    <Paragraph Type="Character"><Text>PETR</Text></Paragraph>
    <Paragraph Type="Parenthetical"><Text>(tiše)</Text></Paragraph>
    <Paragraph Type="Dialogue"><Text>Kde je &amp; &lt;Jana&gt; &#x1F600; &#65;?</Text></Paragraph>
    <!-- a comment -->
    <Paragraph Type="Transition"><Text>STŘIH NA:</Text></Paragraph>
    <Paragraph Number="2" Type="Scene Heading"><Text>EXT. ULICE - NOC</Text></Paragraph>
    <Paragraph Type="General"><Text><![CDATA[Text <v> CDATA]]></Text></Paragraph>
    <Paragraph>
      <DualDialogue>
        <Paragraph Type="Character"><Text>JANA</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Ahoj.</Text></Paragraph>
        <Paragraph Type="Character"><Text>PETR</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Ahoj!</Text></Paragraph>
      </DualDialogue>
    </Paragraph>
    <Paragraph Type="Outline 1"><Text>Neznámý typ</Text></Paragraph>
  </Content>
  <TitlePage>
    <Content>
      <Paragraph Alignment="Center" Type="General"><Text>Kavárna\u200B</Text></Paragraph>
      <Paragraph Alignment="Center" Type="General"><Text>Written by</Text></Paragraph>
      <Paragraph Alignment="Center" Type="General"><Text>Jana Nováková</Text></Paragraph>
      <Paragraph Alignment="Right" Type="General"><Text>17. 12. 2026</Text></Paragraph>
      <Paragraph Alignment="Left" Type="General"><Text>jana@example.com</Text></Paragraph>
      <Paragraph Alignment="Left" Type="General"><Text>+420 000 000 000</Text></Paragraph>
    </Content>
  </TitlePage>
</FinalDraft>`;

// ---- detection
eq('by extension', looksLikeFdx('a.FDX', ''), true);
eq('by content (renamed)', looksLikeFdx('a.txt', '\uFEFF<?xml version="1.0"?>\n<FinalDraft Version="5">'), true);
eq('a Fountain file is not FDX', looksLikeFdx('a.fountain', 'INT. DŮM - DEN\n\nText.'), false);

// ---- mapping
{
  const p = parseFdx(SAMPLE);
  eq('paragraphs mapped by type', shape(p.blocks), [
    ['scene', 'INT. KAVÁRNA - DEN'],
    ['action', 'Petr sedí u okna.'],
    ['character', 'PETR'],
    ['parenthetical', '(tiše)'],
    ['dialogue', 'Kde je & <Jana> 😀 A?'],
    ['transition', 'STŘIH NA:'],
    ['scene', 'EXT. ULICE - NOC'],
    ['action', 'Text <v> CDATA'],
    ['character', 'JANA'],
    ['dialogue', 'Ahoj.'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj!'],
    ['action', 'Neznámý typ'],
  ]);
  eq('scene summary → synopsis', p.blocks[0].synopsis, 'Petr čeká.');
  eq('unknown types counted', p.unknown, 1);
  eq('all scenes numbered → locked numbers', [p.sceneLock?.locked, Object.values(p.sceneLock?.numbers ?? {})], [true, ['1', '2']]);
  eq('title page', p.meta, { title: 'Kavárna', credit: 'Written by', author: 'Jana Nováková', draftDate: '17. 12. 2026', contact: 'jana@example.com\n+420 000 000 000' });
  eq('note: only the unknown types', importNote(p), '1 odstavců neznámého typu je ve scénáři jako akce.');
  // Through the one validation path: the lock survives normalizeProject.
  const proj = newProject(p.blocks);
  proj.sceneLock = p.sceneLock!;
  const n = normalizeProject(JSON.parse(JSON.stringify(proj)));
  eq('locked numbers survive validation', [...sceneLabels(n.blocks, n.sceneLock).values()], ['1', '2']);
}

// ---- scene numbers: some missing, duplicates, odd values
{
  const doc = (nums: (string | null)[]) =>
    `<FinalDraft><Content>${nums.map((n, i) => `<Paragraph Type="Scene Heading"${n === null ? '' : ` Number="${n}"`}><Text>INT. ${i}</Text></Paragraph>`).join('')}</Content></FinalDraft>`;
  const some = parseFdx(doc(['1', null, '3']));
  eq('some numbered: not locked', [some.sceneLock, some.numbered, some.scenes], [null, 2, 3]);
  eq('some numbered: told', importNote(some), 'Čísla scén ze souboru mělo 2 z 3 scén – čísla nejsou zamčená, scény se číslují 1, 2, 3 …');
  const dup = parseFdx(doc(['1', '1']));
  eq('duplicate numbers: not locked, told', [dup.sceneLock, importNote(dup)?.includes('opakovala')], [null, true]);
  eq('letters kept (12A, A1)', Object.values(parseFdx(doc(['12', '12A', 'A13'])).sceneLock?.numbers ?? {}), ['12', '12A', 'A13']);
  eq('an unusable number is no number', parseFdx(doc(['1', 'x y z'])).numbered, 1);
  eq('no numbers: nothing said about them', importNote(parseFdx(doc([null, null]))), null);
}

// ---- round trip
{
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. DŮM - DEN', synopsis: 'Začátek & konec' },
    { id: 'a1', type: 'action', text: 'První řádek\nDruhý <řádek> "uvozovky"' },
    { id: 'c1', type: 'character', text: 'PETR' },
    { id: 'p1', type: 'parenthetical', text: '(potichu)' },
    { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
    { id: 't1', type: 'transition', text: 'STŘIH NA:' },
    { id: 's2', type: 'scene', text: 'EXT. ZAHRADA - NOC' },
    { id: 's3', type: 'scene', text: 'INT. SKLEP - NOC' },
  ]);
  p.meta = { title: 'Dům', credit: 'Scénář', author: 'Petr Novák', source: 'Podle povídky', draftDate: '2026-12-17', contact: 'petr@example.com\nPraha' };
  // Locked after s1 and s3 existed; s2 was added later → 1A.
  p.sceneLock = { locked: true, numbers: { s1: '1', s3: '2' } };
  const xml = toFdx(p.meta, p.blocks, p.sceneLock);
  const back = parseFdx(xml);
  eq('round trip: elements and texts', shape(back.blocks), shape(p.blocks));
  eq('round trip: synopsis', back.blocks[0].synopsis, 'Začátek & konec');
  eq('round trip: title page', back.meta, p.meta);
  eq('round trip: locked numbers incl. a later scene', Object.values(back.sceneLock?.numbers ?? {}), ['1', '1A', '2']);
  const unlocked = parseFdx(toFdx(emptyMeta(), p.blocks));
  eq('unlocked project: no numbers, nothing locked', [unlocked.numbered, unlocked.sceneLock], [0, null]);
  eq('no title page when the meta is empty except the default credit', toFdx({ ...emptyMeta(), credit: '' }, p.blocks).includes('TitlePage'), false);
}

// ---- export escaping
{
  eq('markup escaped', xmlText('a & b < c > "d"'), 'a &amp; b &lt; c &gt; &quot;d&quot;');
  eq('characters XML forbids are dropped', xmlText('a\u0000b\u0007c\uFFFEd😀'), 'abcd😀');
  const xml = toFdx(emptyMeta(), [{ id: 'x', type: 'action', text: ']]> <!DOCTYPE x> &amp;' }]);
  eq('cues, headings and transitions in capitals', shape(parseFdx(toFdx(emptyMeta(), [{ id: 'a', type: 'scene', text: 'int. dům - den' }, { id: 'b', type: 'character', text: 'Petr' }, { id: 'c', type: 'dialogue', text: 'Ahoj.' }, { id: 'd', type: 'transition', text: 'střih na:' }])).blocks), [
    ['scene', 'INT. DŮM - DEN'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj.'],
    ['transition', 'STŘIH NA:'],
  ]);
  eq('dangerous text stays text', parseFdx(xml).blocks[0].text, ']]> <!DOCTYPE x> &amp;');
}

// ---- the safe reader
{
  throws('DOCTYPE refused', () => parseFdx('<!DOCTYPE FinalDraft [<!ENTITY x SYSTEM "file:///etc/passwd">]><FinalDraft><Content/></FinalDraft>'), 'DTD');
  throws('ENTITY refused (lowercase too)', () => parseXml('<a><!entity x "y"></a>'), 'DTD');
  throws('unknown entity refused', () => parseXml('<a>&xxe;</a>'), 'neznámou entitu');
  eq('a character reference to a forbidden character is dropped', (parseXml('<a>x&#0;y&#xFFFF;z</a>').children[0] as { children: string[] }).children.join(''), 'xyz');
  throws('mismatched tags', () => parseXml('<a><b></a></b>'), 'nezapadají');
  throws('unclosed tag', () => parseXml('<a><b>'), 'neuzavřené');
  throws('attribute without quotes', () => parseXml('<a x=1></a>'), 'uvozovek');
  throws('unclosed comment', () => parseXml('<a><!-- </a>'), 'komentář');
  throws('not Final Draft', () => parseFdx('<html><body/></html>'), 'FinalDraft');
  throws('no Content', () => parseFdx('<FinalDraft></FinalDraft>'), 'Content');
  throws('too deep', () => parseXml('<a>'.repeat(FDX_LIMITS.depth + 2) + '</a>'.repeat(FDX_LIMITS.depth + 2)), 'vnořený');
  throws('too big', () => parseXml('<a>' + 'x'.repeat(FDX_LIMITS.chars) + '</a>'), 'příliš velký');
  throws('too long paragraph', () => parseFdx(`<FinalDraft><Content><Paragraph><Text>${'x'.repeat(FDX_LIMITS.paragraphChars + 1)}</Text></Paragraph></Content></FinalDraft>`), 'dlouhý odstavec');
  const many = `<FinalDraft><Content>${'<Paragraph><Text>a</Text></Paragraph>'.repeat(1000)}</Content></FinalDraft>`;
  eq('1000 paragraphs read', parseFdx(many).blocks.length, 1000);
  const t = Date.now();
  parseFdx(`<FinalDraft><Content>${'<Paragraph Type="Action"><Text>Věta textu, která je docela dlouhá.</Text></Paragraph>'.repeat(50_000)}</Content></FinalDraft>`);
  eq('50 000 paragraphs in under 3 s', Date.now() - t < 3000, true);
  eq('control characters out of the script text', parseFdx('<FinalDraft><Content><Paragraph><Text>a\u0001b\tc</Text></Paragraph></Content></FinalDraft>').blocks[0].text, 'ab c');
}


// ---- G4: prototype names, huge title page / summary, numbers in capitals, more limits
{
  throws('&constructor; is no entity', () => parseXml('<a>&constructor;</a>'), 'neznámou entitu');
  throws('&__proto__; is no entity', () => parseXml('<a>&__proto__;</a>'), 'neznámou entitu');
  const proto = parseFdx('<FinalDraft><Content><Paragraph Type="constructor"><Text>a</Text></Paragraph><Paragraph Type="__proto__"><Text>b</Text></Paragraph><Paragraph Type="toString"><Text>c</Text></Paragraph></Content></FinalDraft>');
  eq('Type="constructor" & co.: action, counted as unknown', [shape(proto.blocks), proto.unknown], [[['action', 'a'], ['action', 'b'], ['action', 'c']], 3]);
  const huge = 'x'.repeat(190_000) + '\u200B';
  const many = Array.from({ length: 50 }, () => `<Paragraph><Text>${huge}</Text></Paragraph>`).join('');
  const t = Date.now();
  const big = parseFdx(`<FinalDraft><Content><Paragraph Type="Scene Heading"><SceneProperties><Summary>${many}</Summary></SceneProperties><Text>INT. A</Text></Paragraph></Content><TitlePage><Content><Paragraph Alignment="Center"><Text>T</Text></Paragraph>${many.replaceAll('<Paragraph>', '<Paragraph Alignment="Left">')}</Content></TitlePage></FinalDraft>`);
  eq('a huge summary and contact: cut first, quickly', [big.blocks[0].synopsis?.length, big.meta.contact?.length, Date.now() - t < 3000], [10_000, 2000, true]);
  const emoji = parseFdx(`<FinalDraft><Content><Paragraph Type="Scene Heading"><SceneProperties><Summary><Paragraph><Text>${'😀'.repeat(12_000)}</Text></Paragraph></Summary></SceneProperties><Text>INT. A</Text></Paragraph></Content></FinalDraft>`);
  eq('never half an emoji at the end', /[\uD800-\uDBFF]$/.test(emoji.blocks[0].synopsis ?? ''), false);
  const lower = parseFdx('<FinalDraft><Content><Paragraph Type="Scene Heading" Number="12a"><Text>INT. A</Text></Paragraph><Paragraph Type="Scene Heading" Number="12b"><Text>INT. B</Text></Paragraph></Content></FinalDraft>');
  eq('scene numbers in capitals', Object.values(lower.sceneLock?.numbers ?? {}), ['12A', '12B']);
  throws('DOCTYPE after a BOM', () => parseFdx('\uFEFF<!doctype x><FinalDraft><Content/></FinalDraft>'), 'DTD');
  throws('too many attributes', () => parseXml(`<a ${Array.from({ length: 100 }, (_, i) => `a${i}="1"`).join(' ')}></a>`), 'atributů');
  throws('millions of text pieces', () => parseXml('<a>' + 'x<?p?>'.repeat(FDX_LIMITS.nodes + 1) + '</a>'), 'příliš mnoho prvků');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
