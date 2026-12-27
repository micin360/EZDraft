// Final Draft XML (#177, D-122): mapping, title page, scene numbers, round trip, the safe XML reader
// (no DTD / entities, limits, malformed files), export escaping.
import { DOCTYPE_MAX, fdxColor, fdxHeaderNote, FDX_LIMITS, FDX_NOTE_CHARS, FDX_NOTES_MAX, FdxError, importNote, looksLikeFdx, parseFdx, parseXml, toFdx, xmlText } from '../src/fdx';
import { readFileSync } from 'node:fs';
import { linesPerPage, textLines } from '../src/paginate';
import { cpuMs } from './cputime';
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

/** FDX with one scene heading per number. */
const xmlOf = (nums: string[]) =>
  `<FinalDraft><Content>${nums.map((n, i) => `<Paragraph Type="Scene Heading" Number="${n}"><Text>INT. ${i}</Text></Paragraph>`).join('')}</Content></FinalDraft>`;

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
    ['general', 'Text <v> CDATA'],
    ['character', 'JANA'],
    ['dialogue', 'Ahoj.'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj!'],
    ['action', 'Neznámý typ'],
  ]);
  eq('scene summary → synopsis', p.blocks[0].synopsis, 'Petr čeká.');
  eq('unknown types counted', p.unknown, 1);
  eq('numbered 1, 2 in order → used, not locked', [p.sceneLock, p.plainNumbers, p.numbered], [null, true, 2]);
  eq('title page', p.meta, { title: 'Kavárna', credit: 'Written by', author: 'Jana Nováková', draftDate: '17. 12. 2026', contact: 'jana@example.com\n+420 000 000 000' });
  eq('note: only the unknown types', importNote(p), '1 odstavec neznámého typu je ve scénáři jako akce.');
  // Through the one validation path: a lock survives normalizeProject.
  const prod = parseFdx(xmlOf(['3', '7']));
  const proj = newProject(prod.blocks);
  proj.sceneLock = prod.sceneLock!;
  const n = normalizeProject(JSON.parse(JSON.stringify(proj)));
  eq('locked numbers survive validation', [n.sceneLock.locked, [...sceneLabels(n.blocks, n.sceneLock).values()]], [true, ['3', '7']]);
}

// ---- scene numbers: some missing, duplicates, odd values
{
  const doc = (nums: (string | null)[]) =>
    `<FinalDraft><Content>${nums.map((n, i) => `<Paragraph Type="Scene Heading"${n === null ? '' : ` Number="${n}"`}><Text>INT. ${i}</Text></Paragraph>`).join('')}</Content></FinalDraft>`;
  const labels = (p: ReturnType<typeof parseFdx>) => [...sceneLabels(p.blocks, p.sceneLock ?? undefined).values()];
  const some = parseFdx(doc(['5', null, '7', null, null]));
  eq('some numbered: the numbers of the file stay, the others follow the scene before (#604)', [labels(some), some.numbered, some.scenes], [['5', '5A', '7', '7A', '7B'], 2, 5]);
  eq('some numbered: told how many are missing', importNote(some), 'Číslo v souboru nemají 3 z 5 scén – čísla ze souboru zůstala, chybějící se doplnila podle předchozí scény (např. 12A).');
  const gap = parseFdx(doc(['1', null, '3']));
  eq('some numbered as they would be anyway: not locked, told', [gap.sceneLock, labels(gap), importNote(gap)], [null, ['1', '2', '3'], 'Číslo v souboru nemá 1 z 3 scén – scény se číslují 1, 2, 3 …']);
  const dup = parseFdx(doc(['1', '1', '4']));
  const odd = parseFdx(doc(['12.1', null, null, '13']));
  eq('after a number of another form its own letters', labels(odd), ['12.1', '12.1A', '12.1B', '13']);
  const tl = cpuMs();
  const lots = parseFdx(doc(Array.from({ length: 20_000 }, (_, i) => (i % 2 ? null : `${Math.floor(i / 180) + 1}.${(i / 2) % 90}`))));
  eq('thousands of missing numbers: quick', [labels(lots).length, cpuMs() - tl < 4000], [20_000, true]);
  eq('duplicate numbers: the first keeps it, told', [labels(dup), importNote(dup)?.includes('(z toho 1 má číslo, které už má jiná scéna)')], [['1', '1A', '4'], true]);
  eq('letters kept (12A, A1)', Object.values(parseFdx(doc(['12', '12A', 'A13'])).sceneLock?.numbers ?? {}), ['12', '12A', 'A13']);
  // Production numbers only (PM 2026-12-17): plain 1 … N in order is used, not locked.
  const plain = parseFdx(doc(['1', '2', '3']));
  eq('1, 2, 3 in order: not locked, nothing said', [plain.sceneLock, plain.plainNumbers, importNote(plain)], [null, true, null]);
  const plainLabels = sceneLabels(plain.blocks, plain.sceneLock ?? undefined);
  eq('1, 2, 3 in order: the same numbers come out', [...plainLabels.values()], ['1', '2', '3']);
  eq('another order (1, 3, 2): locked', Object.values(parseFdx(doc(['1', '3', '2'])).sceneLock?.numbers ?? {}), ['1', '3', '2']);
  eq('a gap (1, 2, 4): locked', parseFdx(doc(['1', '2', '4'])).sceneLock?.locked, true);
  eq('not from 1 (2, 3): locked', parseFdx(doc(['2', '3'])).sceneLock?.locked, true);
  eq('a letter (1, 1A, 2): locked', parseFdx(doc(['1', '1A', '2'])).sceneLock?.locked, true);
  eq('a decimal (1, 1.1): locked', parseFdx(doc(['1', '1.1'])).sceneLock?.locked, true);
  eq('leading zero (01, 02): locked as written', Object.values(parseFdx(doc(['01', '02'])).sceneLock?.numbers ?? {}), ['01', '02']);
  eq('a single scene numbered 1: not locked', parseFdx(doc(['1'])).sceneLock, null);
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
  // A locked project numbered 1, 2, 3 in order comes back unlocked with the same numbers.
  const inOrder = { locked: true, numbers: { s1: '1', s2: '2', s3: '3' } };
  const plainBack = parseFdx(toFdx(p.meta, p.blocks, inOrder));
  eq('round trip: locked 1, 2, 3 → same numbers, not locked', [plainBack.sceneLock, [...sceneLabels(plainBack.blocks).values()]], [null, ['1', '2', '3']]);
  const unlocked = parseFdx(toFdx(emptyMeta(), p.blocks));
  eq('unlocked project: no numbers, nothing locked', [unlocked.numbered, unlocked.sceneLock], [0, null]);
  eq('no title page when the meta is empty except the default credit', toFdx(emptyMeta(), p.blocks).includes('TitlePage'), false);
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
  // One plain DOCTYPE line at the start (#680): passed over; anything more is refused as before.
  const DT = '<!DOCTYPE FinalDraft SYSTEM "Final Draft Document Type Definition">';
  const BODY = '<FinalDraft><Content><Paragraph><Text>a</Text></Paragraph></Content></FinalDraft>';
  const texts = (s: string) => parseFdx(s).blocks.map((b) => b.text);
  eq('#680 a plain DOCTYPE at the start: read', [
    DT + BODY,
    `\uFEFF<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\r\n<!-- a --><?p?>\r\n\t ${DT}\r\n${BODY}`,
    `<!DOCTYPE FinalDraft>${BODY}`,
    `<!DOCTYPE\nFinalDraft PUBLIC '-//a "b" > //EN' "x'y">${BODY}`,
  ].map(texts), [['a'], ['a'], ['a'], ['a']]);
  for (const [name, s] of [
    ['a second one', DT + DT + BODY],
    ['one inside the document', BODY.replace('<Content>', `<Content>${DT}`)],
    ['one after the document', BODY + DT],
    ['a second one inside', DT + BODY.replace('<Content>', `<Content>${DT}`)],
    ['one after a text', `a${DT}${BODY}`],
    ['an empty internal subset', `<!DOCTYPE FinalDraft []>${BODY}`],
    ['an internal subset after a system id', `<!DOCTYPE FinalDraft SYSTEM "x" [<!ENTITY a "b">]>${BODY}`],
    ['a subset without an entity', `<!DOCTYPE FinalDraft [<!ELEMENT a ANY>]>${BODY}`],
    ['a tag in it', `<!DOCTYPE FinalDraft <a>${BODY}`],
    ['a plain one and an entity later', `${DT}<!ENTITY a "b">${BODY}`],
    ['an entity before it', `<!--<!ENTITY a "b">-->${DT}${BODY}`],
    ['an entity in an instruction before it', `<?p <!ENTITY a "b">?>${DT}${BODY}`],
    ['a second one in lower case', `${DT}<!doctype x>${BODY}`],
    ['one in CDATA inside', DT + BODY.replace('>a<', `><![CDATA[${DT}]]><`)],
    ['one in a comment inside', DT + BODY.replace('<Content>', `<!--${DT}--><Content>`)],
    ['a bracket in its quotes', `<!DOCTYPE a SYSTEM "[">${BODY}`],
    ['a tag in its quotes', `<!DOCTYPE a SYSTEM "<a">${BODY}`],
    ['spaces and a comment never closed', `  <!-- ${DT}`],
    ['another in a comment before it', `<!--<!DOCTYPE a>-->${DT}${BODY}`],
    ['no space after the word', `<!DOCTYPEFinalDraft>${BODY}`],
    ['lower case', `<!doctype FinalDraft>${BODY}`],
    ['never closed', '<!DOCTYPE FinalDraft'],
    ['an open quote', `<!DOCTYPE FinalDraft SYSTEM "x>`],
    ['a comment before it never closed', `<!-- ${DT}${BODY}`.replace('-->', '')],
    ['too long', `<!DOCTYPE FinalDraft SYSTEM "${'x'.repeat(DOCTYPE_MAX)}">${BODY}`],
  ] as const) throws(`#680 refused: ${name}`, () => parseFdx(s), 'DTD');
  const at = (n: number) => `<!DOCTYPE a${' '.repeat(n - 12)}>`;
  eq('#680 the longest one read', [at(DOCTYPE_MAX).length, texts(at(DOCTYPE_MAX) + BODY)], [DOCTYPE_MAX, ['a']]);
  throws('#680 … one character more is refused', () => parseFdx(at(DOCTYPE_MAX + 1) + BODY), 'DTD');
  throws('#680 the entities stay unknown', () => parseFdx(DT + BODY.replace('>a<', '>&a;<')), 'neznámou entitu');
  throws('#680 only in an .fdx (Word shares the reader)', () => parseXml(DT + BODY), 'DTD');
  const t0 = cpuMs();
  for (const s of [`<!DOCTYPE ${'"\''.repeat(5_000_000)}`, `<!DOCTYPE a${' '.repeat(10_000_000)}`, '<!-- -->'.repeat(2_000_000) + '<!DOCTYPE a [', '<!--'.repeat(4_000_000) + DT]) throws('#680 a huge crafted start is refused', () => parseFdx(s), 'DTD');
  eq('#680 a long start that is fine is read', texts('<!-- -->'.repeat(1_000_000) + DT + BODY), ['a']);
  eq('#680 … quickly', cpuMs() - t0 < 4000, true);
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
  const t = cpuMs();
  parseFdx(`<FinalDraft><Content>${'<Paragraph Type="Action"><Text>Věta textu, která je docela dlouhá.</Text></Paragraph>'.repeat(50_000)}</Content></FinalDraft>`);
  eq('50 000 paragraphs in under 8 s', cpuMs() - t < 8000, true);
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
  const t = cpuMs();
  const big = parseFdx(`<FinalDraft><Content><Paragraph Type="Scene Heading"><SceneProperties><Summary>${many}</Summary></SceneProperties><Text>INT. A</Text></Paragraph></Content><TitlePage><Content><Paragraph Alignment="Center"><Text>T</Text></Paragraph>${many.replaceAll('<Paragraph>', '<Paragraph Alignment="Left">')}</Content></TitlePage></FinalDraft>`);
  eq('a huge summary and contact: cut first, quickly', [big.blocks[0].synopsis?.length, big.meta.contact?.length, cpuMs() - t < 8000], [10_000, 2000, true]);
  const emoji = parseFdx(`<FinalDraft><Content><Paragraph Type="Scene Heading"><SceneProperties><Summary><Paragraph><Text>${'😀'.repeat(12_000)}</Text></Paragraph></Summary></SceneProperties><Text>INT. A</Text></Paragraph></Content></FinalDraft>`);
  eq('never half an emoji at the end', /[\uD800-\uDBFF]$/.test(emoji.blocks[0].synopsis ?? ''), false);
  const lower = parseFdx('<FinalDraft><Content><Paragraph Type="Scene Heading" Number="12a"><Text>INT. A</Text></Paragraph><Paragraph Type="Scene Heading" Number="12b"><Text>INT. B</Text></Paragraph></Content></FinalDraft>');
  eq('scene numbers in capitals', Object.values(lower.sceneLock?.numbers ?? {}), ['12A', '12B']);
  throws('DOCTYPE after a BOM', () => parseFdx('\uFEFF<!doctype x><FinalDraft><Content/></FinalDraft>'), 'DTD');
  throws('too many attributes', () => parseXml(`<a ${Array.from({ length: 100 }, (_, i) => `a${i}="1"`).join(' ')}></a>`), 'atributů');
  throws('millions of text pieces', () => parseXml('<a>' + 'x<?p?>'.repeat(FDX_LIMITS.nodes + 1) + '</a>'), 'příliš mnoho prvků');
}


// ---- G4 qa: title pages with missing parts, limits at their edges, a realistic Final Draft file
{
  const rt = (m: Partial<ReturnType<typeof emptyMeta>>) => parseFdx(toFdx({ ...emptyMeta(), ...m }, [{ id: 's', type: 'scene', text: 'INT. A' }])).meta;
  eq('no title, author only: no title invented', rt({ author: 'Petr' }), { credit: 'Scénář', author: 'Petr' });
  eq('no author, a source: the source stays the source', rt({ title: 'Dům', source: 'Podle povídky' }), { title: 'Dům', credit: 'Scénář', source: 'Podle povídky' });
  eq('no credit: title and author', rt({ title: 'Dům', credit: '', author: 'Petr' }), { title: 'Dům', author: 'Petr', credit: '' });
  eq('a title starting with "By" stays a title', rt({ title: 'By the Sea', credit: '' }), { title: 'By the Sea', credit: '' });
  eq('plural of the note', [importNote({ meta: {}, blocks: [], sceneLock: null, numbered: 0, scenes: 0, unknown: 3 }), importNote({ meta: {}, blocks: [], sceneLock: null, numbered: 0, scenes: 0, unknown: 7 })], ['3 odstavce neznámého typu jsou ve scénáři jako akce.', '7 odstavců neznámého typu je ve scénáři jako akce.']);
  throws('too many elements', () => parseXml('<r>' + '<a/>'.repeat(FDX_LIMITS.nodes) + '</r>'), 'příliš mnoho prvků');
  throws('too many paragraphs', () => parseFdx('<FinalDraft><Content>' + '<Paragraph/>'.repeat(FDX_LIMITS.paragraphs + 1) + '</Content></FinalDraft>'), 'příliš mnoho odstavců');
  const nest = (n: number) => '<a>'.repeat(n) + '</a>'.repeat(n);
  eq('exactly the depth limit is read', parseXml(nest(FDX_LIMITS.depth)).children.length, 1);
  throws('one level deeper is refused', () => parseXml(nest(FDX_LIMITS.depth + 1)), 'vnořený');
  const fd13 = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\r
<FinalDraft DocumentType="Script" Template="No" Version="5">\r
  <Content>\r
    <Paragraph Type="Scene Heading" Number="1"><SceneProperties Length="1 2/8" Page="1" Title=""><SceneArcBeats><CharacterArcBeat Name="PETR"><Paragraph Type="General"><Text>arc</Text></Paragraph></CharacterArcBeat></SceneArcBeats><Summary><Paragraph><Text>První řádek</Text></Paragraph><Paragraph><Text>Druhý řádek</Text></Paragraph></Summary></SceneProperties><Text>INT. DŮM\r\nKUCHYŇ - DEN</Text></Paragraph>\r
    <Paragraph Type="Action"><ScriptNote ID="1"><Paragraph><Text>poznámka</Text></Paragraph></ScriptNote><Text>Ráno.\r\nDruhý řádek.</Text></Paragraph>\r
    <Paragraph Type="Action"/>\r
    <Paragraph Type="Character"><DynamicLabel Type="Page #"/><Text></Text><Text>PETR</Text></Paragraph>\r
    <Paragraph Type="Dialogue" Alignment=""><Text Font="Courier Final Draft" Size="12" Style="Bold+Italic">Ahoj</Text><Text>!</Text></Paragraph>\r
  </Content>\r
  <HeaderAndFooter FooterFirstPage="Yes"><Header><Paragraph><DynamicLabel Type="Page #"/><Text>.</Text></Paragraph></Header></HeaderAndFooter>\r
  <ElementSettings Type="Character"><FontSpec AllCaps="Yes"/></ElementSettings>\r
  <SmartType><Characters><Character>PETR</Character></Characters></SmartType>\r
</FinalDraft>\r
`;
  const real = parseFdx(fd13);
  eq('a realistic file: script only (no notes, labels, settings)', shape(real.blocks), [
    ['scene', 'INT. DŮM KUCHYŇ - DEN'],
    ['action', 'Ráno.\nDruhý řádek.'],
    ['action', ''],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj!'],
  ]);
  eq('a summary of two paragraphs: two lines', real.blocks[0].synopsis, 'První řádek\nDruhý řádek');
  const multi = parseFdx(toFdx(emptyMeta(), [{ id: 's', type: 'scene', text: 'INT. A', synopsis: 'jedna\ndvě' }, { id: 'd', type: 'dialogue', text: 'řádek 1\nřádek 2' }]));
  eq('round trip: lines in a synopsis and a dialogue', [multi.blocks[0].synopsis, multi.blocks[1].text], ['jedna\ndvě', 'řádek 1\nřádek 2']);
}


// ---- ScriptNotes (#601, D-212): apart from the text, at their element; our own samples of both layouts
{
  const note = (attrs: string, ...lines: string[]) => `<ScriptNote ${attrs}>\n  ${lines.map((l) => `<Paragraph Alignment="Left"><Text Font="Arial" RevisionID="3" Style="Bold">${l}</Text></Paragraph>`).join('')}\n</ScriptNote>`;
  const file = (content: string, rest = '') => `<FinalDraft Version="5"><Content>${content}</Content>${rest}</FinalDraft>`;
  type P = ReturnType<typeof parseFdx>;
  const by = (p: P) => (p.scriptNotes ?? []).map((n) => [p.blocks.find((b) => b.id === n.blockId)?.text, n.text]);
  const part = (p: P) => (p.scriptNotes ?? []).map((n) => (n.start === undefined ? null : p.blocks.find((b) => b.id === n.blockId)!.text.slice(n.start, n.end)));
  const body = (n1: string, n2: string, n3: string) =>
    `<Paragraph Type="Scene Heading" Number="1">${n1}<SceneProperties><Summary><Paragraph><Text>Shrnutí.</Text></Paragraph></Summary></SceneProperties><Text>INT. DÍLNA - DEN</Text></Paragraph>` +
    `<Paragraph Type="Action">${n1}<Text>Olga </Text>${n2}<Text RevisionID="1" Style="Bold">brousí</Text><Text> nůž.</Text>${n3}</Paragraph>` +
    `<Paragraph><DualDialogue><Paragraph Type="Character"><Text>OLGA</Text></Paragraph><Paragraph Type="Parenthetical">${n1}<Text>tiše</Text></Paragraph><Paragraph Type="Dialogue"><Text>Slyšíš?</Text>${n2}</Paragraph><Paragraph Type="Character">${n3}<Text>IVO</Text></Paragraph><Paragraph Type="Dialogue"><Text>Ne.</Text></Paragraph></DualDialogue></Paragraph>`;
  const revs = '<Revisions ActiveSet="1"><Revision ID="1" Name="Blue"/><Revision ID="3" Name="Yellow"/></Revisions>';
  const bare = parseFdx(file(body('', '', ''), revs));
  const p = parseFdx(file(body(note('Name="" Type=""', 'první'), note('Name="" Type=""', 'druhá', 'a dál'), note('Name="" Type=""', 'třetí')), revs));
  const clean = (x: P) => {
    const i = new Map(x.blocks.map((b, k) => [b.id, k]));
    return [x.blocks.map(({ id: _, ...b }) => b), x.textMarks?.map((m) => [i.get(m.blockId), m.start, m.end, m.kind]), x.revisions?.list.map((r) => r.name), Object.entries(x.revisions?.marks ?? {}).map(([id, m]) => [i.get(id), m.m.map(([a, b]) => [a, b])])];
  };
  eq('ScriptNotes change nothing in the text, the revision marks and the formatting', clean(p), clean(bare));
  eq('the marks are there to be moved', [bare.textMarks?.length, bare.revisions?.list.length], [1, 1]);
  eq('ScriptNotes: before the first run, between runs, at the end, in a dual dialogue – each at its element', by(p), [
    ['INT. DÍLNA - DEN', 'první'],
    ['Olga brousí nůž.', 'první'],
    ['Olga brousí nůž.', 'druhá\na dál'],
    ['Olga brousí nůž.', 'třetí'],
    ['(tiše)', 'první'],
    ['Slyšíš?', 'druhá\na dál'],
    ['IVO', 'třetí'],
  ]);
  eq('without notes nothing is added', [bare.scriptNotes, bare.noteLoss, importNote(bare)], [undefined, undefined, null]);

  const one = (attrs: string, ...lines: string[]) => parseFdx(file(`<Paragraph Type="Action">${note(attrs, ...lines)}<Text>Olga čeká.</Text></Paragraph>`));
  const first = (x: P) => x.scriptNotes?.[0];
  eq('the name first, then a type without a tag, then the text', first(one('Name="Nápad" Type="Joke"', 'Zkusit s kočkou.'))?.text, 'Nápad\nTyp: Joke\nZkusit s kočkou.');
  eq('a name repeated in the text is there once', [first(one('Name="Ahoj" Type=""', 'Ahoj'))?.text, first(one('Name="Ahoj" Type=""', 'Ahoj', 'víc'))?.text, first(one('Name="Ahoj" Type=""', 'Ahojte'))?.text], ['Ahoj', 'Ahoj\nvíc', 'Ahoj\nAhojte']);
  eq('a type that is a tag: the tag, not in the text', ['Character', 'postava', 'DIALOGUE', 'Structure', 'constructor'].map((t) => { const n = first(one(`Name="" Type="${t}"`, 'x')); return [n?.tag ?? null, n?.text]; }), [['tcharacter', 'x'], ['tcharacter', 'x'], ['tdialog', 'x'], ['tstructure', 'x'], [null, 'Typ: constructor\nx']]);
  eq('a name without a text is a note', first(one('Name="Delší" Type=""', ''))?.text, 'Delší');
  const empty = one('Name="" Type="" Color="#FFFF00000000"', '  ');
  const spaced = one('', ` ${'ž'.repeat(FDX_NOTE_CHARS + 2_000)}`);
  eq('a long note with spaces around: cut and said', [first(spaced)?.text.length, spaced.noteLoss?.cut], [FDX_NOTE_CHARS, 1]);
  const named = one(`Name="${'n'.repeat(FDX_NOTE_CHARS + 1)}"`, 'x');
  eq('a name over the limit: cut and said', [first(named)?.text.length, named.noteLoss?.cut], [FDX_NOTE_CHARS, 1]);
  eq('the name stays first when the text starts with it', first(one('Name="Ahoj" Type="Joke"', 'Ahoj', 'víc'))?.text, 'Ahoj\nTyp: Joke\nvíc');
  eq('#680 an empty note is left out and said', [empty.scriptNotes, importNote(empty)], [undefined, '1 prázdná poznámka ScriptNotes je vynechaná.']);
  const empties = (n: number) => importNote(parseFdx(file(`<Paragraph Type="Action">${note('Name="" Type=""', '').repeat(n)}${note('', 'x')}<Text>Olga čeká.</Text></Paragraph>`)));
  eq('#680 … more of them, beside one that came over', [empties(2), empties(5), empties(0)], ['2 prázdné poznámky ScriptNotes jsou vynechané.', '5 prázdných poznámek ScriptNotes je vynechaných.', null]);
  const typed = one('Name="" Type="Joke"', '');
  eq('only a type: left out and said', [typed.scriptNotes, importNote(typed)], [undefined, '1 poznámka ScriptNotes bez textu i názvu (jen typ) je vynechaná.']);
  const who = first(one('Author="Eva" DateTime="20220511T204924"', 'x'));
  eq('the author and the time', [who?.author, who?.created], ['Eva', new Date(2022, 4, 11, 20, 49, 24).toISOString()]);
  const nobody = first(one('Author="" WriterName="undefined" DateTime="20221341T204924"', 'x'));
  eq('no author and an impossible time: none', [nobody?.author, nobody?.created], [undefined, undefined]);
  eq('a colour of its own is said, the default ones are not', ['#FFFF00000000', '#000000000000', '#RRRRGGGGBBBB', '#FFFFFFFFFFFF'].map((c) => importNote(one(`Color="${c}"`, 'x'))), ['1 poznámka ScriptNotes má v souboru vlastní barvu – ta se nepřenáší, barvu určuje štítek.', null, null, null]);
  eq('invisible and control characters out of a note', first(one('Name="A\u200Bb"', 'x\u202Ey&#9;z'))?.text, 'Ab\nxy z');

  // Final Draft 13: the notes after the script, a range in the text of the whole script (paragraphs one apart,
  // the one holding a dual dialogue counts too).
  const script =
    '<Paragraph Type="Scene Heading"><Text>INT. DÍLNA - DEN</Text></Paragraph><Paragraph Type="Action"><Text>Olga </Text><Text>brousí nůž.</Text></Paragraph><Paragraph Type="Action"/>' +
    '<Paragraph><DualDialogue><Paragraph Type="Character"><Text>OLGA</Text></Paragraph><Paragraph Type="Parenthetical"><Text>velmi tiše</Text></Paragraph><Paragraph Type="Character"><Text>IVO</Text></Paragraph><Paragraph Type="Dialogue"><Text>Co je?</Text></Paragraph></DualDialogue></Paragraph><Paragraph Type="Action"><Text>Ticho.</Text></Paragraph>';
  const text = 'INT. DÍLNA - DEN\nOlga brousí nůž.\n\n\nOLGA\nvelmi tiše\nIVO\nCo je?\nTicho.';
  const at = (w: string) => { const i = text.indexOf(w); return `${i},${i + w.length}`; };
  const r13 = (...ranges: string[]) => parseFdx(file(script, `<ScriptNotes>${ranges.map((r, i) => note(`Id="${i}" Range="${r}" WriterName="Iva"`, `p${i}`)).join('')}</ScriptNotes>`));
  const words = r13(at('brousí'), at('tiše'), at('IVO'), at('je?'), at('Ticho'), at('INT.'));
  eq('FD 13: each note on the words of its range, in the order of the script', (words.scriptNotes ?? []).map((n, i) => [n.text, part(words)[i], n.author]), [['p5', 'INT.', 'Iva'], ['p0', 'brousí', 'Iva'], ['p1', 'tiše', 'Iva'], ['p2', 'IVO', 'Iva'], ['p3', 'je?', 'Iva'], ['p4', 'Ticho', 'Iva']]);
  eq('FD 13: nothing said when all have their place', importNote(words), null);
  const long = r13(at('nůž.\n\n\nOLGA'), at('\n\n\nOLGA'));
  eq('FD 13: over more paragraphs = the part in the first with some of it', [by(long).map((x) => x[0]), part(long)], [['Olga brousí nůž.', 'OLGA'], ['nůž.', 'OLGA']]);
  const caret = r13(`${text.indexOf('Olga')},${text.indexOf('Olga')}`, `${text.indexOf('\n\n\n')},${text.indexOf('\n\n\n')}`, `${text.indexOf('\n\n') + 1},${text.indexOf('\n\n') + 1}`, `${text.indexOf('\nOLGA')},${text.indexOf('\nOLGA')}`);
  eq('FD 13: a place without words = the whole element', [by(caret).map((x) => x[0]), part(caret)], [['Olga brousí nůž.', 'Olga brousí nůž.', '', 'OLGA'], [null, null, null, null]]);
  const lost = parseFdx(file(script, `<TitlePage><Content><Paragraph Alignment="Center">${note('', 'na titulu')}<Text>Dílna</Text></Paragraph></Content></TitlePage><ScriptNotes>${note('Range="9000,9004"', 'mimo')}${note('Range="x"', 'bez místa')}</ScriptNotes><UnanchoredScriptNotes>${note('Name="Smazané"', '')}</UnanchoredScriptNotes>`));
  eq('a note without a place is at the first element and said', [by(lost), lost.meta.title, importNote(lost)], [['na titulu', 'mimo', 'bez místa', 'Smazané'].map((t) => ['INT. DÍLNA - DEN', t]), 'Dílna', '4 poznámky ScriptNotes v souboru nemají místo ve scénáři – jsou u prvního prvku.']);
  const mid = (range: string) => parseFdx(file(`<Paragraph Type="Action"><Text>Ráno.</Text></Paragraph><Paragraph Type="Action">${note(`Range="${range}"`, 'x')}<Text>Olga čeká.</Text></Paragraph>`));
  eq('a range of a note inside its paragraph: in the script, else in the paragraph, else all of it', ['11,15', '0,4', '40,50', '2,2'].map((r) => [by(mid(r))[0][0], part(mid(r))[0]]), [['Olga čeká.', 'čeká'], ['Olga čeká.', 'Olga'], ['Olga čeká.', null], ['Olga čeká.', null]]);
  const beside = parseFdx(file(`${note('', 'volná')}<Paragraph Type="Action"><Text>Ráno.</Text></Paragraph><Paragraph>${note('', 'vedle')}<DualDialogue>${note('', 'uvnitř')}<Paragraph Type="Character"><Text>OLGA</Text></Paragraph></DualDialogue></Paragraph>`));
  eq('a note beside the paragraphs of the script is not lost', [by(beside), beside.noteLoss?.loose], [[['Ráno.', 'volná'], ['OLGA', 'vedle'], ['OLGA', 'uvnitř']], 1]);
  const only = parseFdx(file('', `<ScriptNotes>${note('', 'sama')}</ScriptNotes>`));
  eq('a file of notes only: an empty element holds them', [shape(only.blocks), by(only)], [[['action', '']], [['', 'sama']]]);

  const br = parseFdx(file('<Paragraph Type="Scene Heading"><Text>INT. A\n\nDEN</Text></Paragraph><Paragraph Type="Action"><Text>Ticho.</Text></Paragraph>', `<ScriptNotes>${note('Range="5,14"', 'x')}</ScriptNotes>`));
  eq('a range from a heading with joined line breaks: the whole heading', [by(br)[0][0], part(br)[0]], ['INT. A DEN', null]);
  const crowd = parseFdx(file('<ScriptNote/>'.repeat(200_000) + `<Paragraph><DualDialogue>${'<ScriptNote/>'.repeat(200_000)}</DualDialogue></Paragraph><Paragraph><Text>a</Text></Paragraph>`));
  eq('hundreds of thousands of empty notes: the file is read', [crowd.blocks.length, crowd.scriptNotes], [1, undefined]);
  eq('the export writes no notes', toFdx(emptyMeta(), p.blocks).includes('ScriptNote'), false);

  // A hostile file: counted and cut, never refused for its notes, quickly.
  const t0 = cpuMs();
  const many = parseFdx(file('<Paragraph/>'.repeat(20_000) + `<Paragraph><Text>a</Text>${note('', 'x').repeat(FDX_NOTES_MAX - 1)}</Paragraph>`, `<ScriptNotes>${note('Range="0,999999999"', 'y').repeat(3)}</ScriptNotes>`));
  eq('at most 5000 notes, the rest said', [many.scriptNotes?.length, many.noteLoss?.over, importNote(many)?.includes('2 poznámky ScriptNotes nad 5 000 z jednoho souboru jsou vynechané.')], [FDX_NOTES_MAX, 2, true]);
  const huge = one('Name="N"', 'ž'.repeat(FDX_LIMITS.paragraphChars + 5));
  eq('a huge note: cut and said, the file still read', [first(huge)?.text.length, shape(huge.blocks), importNote(huge)], [FDX_NOTE_CHARS, [['action', 'Olga čeká.']], '1 poznámka ScriptNotes je zkrácená na 10 000 znaků.']);
  eq('exactly the limit is not cut', [first(one('', 'ž'.repeat(FDX_NOTE_CHARS)))?.text.length, one('', 'ž'.repeat(FDX_NOTE_CHARS)).noteLoss], [FDX_NOTE_CHARS, undefined]);
  eq('never half an emoji at the cut', /[\uD800-\uDBFF]$/.test(first(one('', `a${'😀'.repeat(FDX_NOTE_CHARS)}`))!.text), false);
  eq('notes read quickly', cpuMs() - t0 < 8000, true);
}

// ---- title page: a line that is only a credit decides (#601)
{
  const tp = (...ls: [string, string][]) => parseFdx(`<FinalDraft><Content/><TitlePage><Content>${ls.map(([a, t]) => `<Paragraph Alignment="${a}"><Text>${xmlText(t)}</Text></Paragraph>`).join('')}</Content></TitlePage></FinalDraft>`).meta;
  const C = 'Center';
  eq('a title of two lines', tp([C, 'Balada'], [C, 'o starém mlýně'], [C, 'by'], [C, 'Olga Malá'], [C, 'Podle povídky'], ['Left', 'olga@example.com']), { title: 'Balada o starém mlýně', credit: 'by', author: 'Olga Malá', source: 'Podle povídky', contact: 'olga@example.com' });
  eq('the credit and the author not centred', tp([C, 'Mlýn'], ['Full', 'Written by'], ['Full', 'Olga Malá'], ['Full', 'Dlouhá 1']), { title: 'Mlýn', credit: 'Written by', author: 'Olga Malá', contact: 'Dlouhá 1' });
  eq('nothing centred', tp(['Left', 'Mlýn'], ['Left', 'Napsal:'], ['Left', 'Ivo Malý']), { title: 'Mlýn', credit: 'Napsal:', author: 'Ivo Malý' });
  eq('credits known', ['Written and directed by', 'Screenplay & story by', 'An original screenplay by', 'Napsala', 'Napsali', 'Napsal/a', 'Napsal(a)', 'Scénář a režie', 'Autorka', 'SCÉNÁŘ', 'Created by', 'Screenplay'].map((c) => tp([C, 'A'], [C, 'B'], [C, c], [C, 'X']).title), Array(12).fill('A B'));
  eq('a date and a contact above the credit are no title', tp(['Right', '17. 12. 2026'], ['Left', 'olga@example.com'], [C, 'Mlýn'], [C, 'Napsala'], [C, 'Olga']), { title: 'Mlýn', credit: 'Napsala', author: 'Olga', draftDate: '17. 12. 2026', contact: 'olga@example.com' });
  eq('a heading „Scénář“ above the title is not the credit of it', tp([C, 'SCÉNÁŘ'], [C, 'Mlýn'], [C, 'Napsala'], [C, 'Olga']), { title: 'Mlýn', credit: 'Napsala', author: 'Olga' });
  eq('two authors on their own lines', tp([C, 'Mlýn'], [C, 'by'], [C, 'Olga'], [C, '&'], [C, 'Ivo'], [C, 'Podle hry']), { title: 'Mlýn', credit: 'by', author: 'Olga & Ivo', source: 'Podle hry' });
  eq('the name on the line of the credit', [tp([C, 'MLÝN'], [C, 'Díl 1 – „2:15“'], [C, 'Written by Olga Malá']), tp([C, 'Mlýn'], [C, 'by O. B. Malá'], ['Right', 'Verze 2']), tp([C, 'Mlýn'], [C, 'Napsala: Olga Malá'])], [
    { title: 'MLÝN Díl 1 – „2:15“', credit: 'Written by', author: 'Olga Malá' },
    { title: 'Mlýn', credit: 'by', author: 'O. B. Malá', draftDate: 'Verze 2' },
    { title: 'Mlýn', credit: 'Napsala', author: 'Olga Malá' },
  ]);
  eq('a title with the word „by“ is no credit', [tp([C, 'By the Sea'], [C, 'Olga Malá']), tp([C, 'Vlak'], [C, 'by Night'], [C, 'Written by'], [C, 'Olga'])], [{ title: 'By the Sea', author: 'Olga Malá' }, { title: 'Vlak by Night', credit: 'Written by', author: 'Olga' }]);
  eq('a corner text and a right one above the title are no title', tp(['Left', 'Studio Potok'], [C, 'Mlýn'], ['Right', 'Final'], [C, 'Napsala'], [C, 'Olga']), { title: 'Mlýn', credit: 'Napsala', author: 'Olga', draftDate: 'Final', contact: 'Studio Potok' });
  eq('a source or a director above the credit is no title', [tp([C, 'Mlýn'], [C, 'Based on the novel by Jan Malý'], [C, 'Written by'], [C, 'Olga Malá']), tp([C, 'Příběhy'], [C, 'from the Mill'], [C, 'by'], [C, 'Olga Malá']).title], [{ title: 'Mlýn', credit: 'Written by', author: 'Olga Malá', source: 'Based on the novel by Jan Malý' }, 'Příběhy from the Mill']);
  eq('a centred date above the credit is the draft date', tp([C, 'Mlýn'], [C, '17. 12. 2026'], [C, 'Napsala'], [C, 'Olga'], [C, 'Podle hry']), { title: 'Mlýn', credit: 'Napsala', author: 'Olga', source: 'Podle hry', draftDate: '17. 12. 2026' });
  // Without such a line, or without an author at it: as before.
  eq('no credit line: the centred lines in order', tp([C, 'Mlýn'], [C, 'Olga Malá'], [C, 'Podle povídky'], ['Right', 'Verze 2']), { title: 'Mlýn', author: 'Olga Malá', source: 'Podle povídky', draftDate: 'Verze 2' });
  eq('a credit with no author below: as before', tp([C, 'Mlýn'], [C, 'Olga Malá'], [C, 'scénář'], ['Left', 'olga@example.com']), { title: 'Mlýn', author: 'Olga Malá', source: 'scénář', contact: 'olga@example.com' });
  eq('the kind of the work under the author', tp([C, 'Mlýn'], [C, 'Olga Malá'], [C, 'Scénář'], [C, '2026']), { title: 'Mlýn', author: 'Olga Malá', source: 'Scénář 2026' });
  const back = (m: Partial<ReturnType<typeof emptyMeta>>) => parseFdx(toFdx({ ...emptyMeta(), ...m }, [{ id: 's', type: 'scene', text: 'INT. A' }])).meta;
  eq('our own export without an author: the contact and the date stay', [back({ title: 'Mlýn', contact: 'Agentura Potok\nPraha' }), back({ title: 'Mlýn', draftDate: 'prosinec 2026' })], [
    { title: 'Mlýn', credit: 'Scénář', contact: 'Agentura Potok\nPraha' },
    { title: 'Mlýn', credit: 'Scénář', draftDate: 'prosinec 2026' },
  ]);
  eq('a title that is a word of a credit', [tp([C, 'Play'], [C, 'by'], [C, 'Olga']), tp([C, 'Autorka'], [C, 'Napsala'], [C, 'Olga'])], [{ title: 'Play', credit: 'by', author: 'Olga' }, { title: 'Autorka', credit: 'Napsala', author: 'Olga' }]);
}

// ---- export settings (#335, D-162): Courier Final Draft 12 pt, the standard tab stops, still readable back
{
  const blocks: Block[] = [
    { id: 's', type: 'scene', text: 'INT. A' },
    { id: 'c', type: 'character', text: 'Petr' },
    { id: 'p', type: 'parenthetical', text: '(tiše)' },
    { id: 'd', type: 'dialogue', text: 'Ahoj.' },
    { id: 't', type: 'transition', text: 'střih na:' },
  ];
  const meta = { ...emptyMeta(), title: 'Dům', author: 'Petr' };
  const xml = toFdx(meta, blocks);
  const settings = [...xml.matchAll(/<ElementSettings Type="([^"]+)"><FontSpec [^>]*Font="([^"]+)"[^>]*Size="(\d+)"/g)].map((m) => [m[1], m[2], m[3]]);
  const types = settings.map((x) => x[0]);
  eq('element settings for every exported type', ['Scene Heading', 'Action', 'Character', 'Parenthetical', 'Dialogue', 'Transition'].every((t) => types.includes(t)), true);
  eq('every element in Courier Final Draft 12 pt', settings.every((x) => x[1] === 'Courier Final Draft' && x[2] === '12'), true);
  const indents = (t: string) => /<ElementSettings Type="([^"]+)">.*?LeftIndent="([\d.]+)" RightIndent="([\d.]+)"/.exec(xml.slice(xml.indexOf(`<ElementSettings Type="${t}">`)))?.slice(2);
  eq('indents from the page edge as the editor lays out (action, character, dialogue)', [indents('Action'), indents('Character'), indents('Dialogue')], [['1.50', '7.50'], ['3.70', '7.50'], ['2.50', '6.00']]);
  eq('a new act starts a page, the end of an act does not', [/<ElementSettings Type="New Act">.*?StartsNewPage="Yes"/.test(xml), /<ElementSettings Type="End of Act">.*?StartsNewPage="No"/.test(xml)], [true, true]);
  eq('shot and general text have settings (capitals for the shot)', [/<ElementSettings Type="Shot"><FontSpec [^>]*Style="AllCaps"/.test(xml), /<ElementSettings Type="General"><FontSpec [^>]*Style=""/.test(xml)], [true, true]);
  eq('a line before an action, none before a dialogue', [/<ElementSettings Type="Action">.*?SpaceBefore="12"/.test(xml), /<ElementSettings Type="Dialogue">.*?SpaceBefore="0"/.test(xml)], [true, true]);
  eq('no page number on the first page', /<HeaderAndFooter [^>]*HeaderFirstPage="No"/.test(xml), true);
  eq('transitions right-aligned', /<ElementSettings Type="Transition">.*?Alignment="Right"/.test(xml), true);
  eq('cues and headings in capitals', /<ElementSettings Type="Character"><FontSpec [^>]*Style="AllCaps"/.test(xml) && /<ElementSettings Type="Scene Heading"><FontSpec [^>]*Style="AllCaps"/.test(xml), true);
  eq('header with the tab stops centre 4.25" and right 7.25"', /<Header>.*<Tabstop Position="4\.25" Type="Center"\/><Tabstop Position="7\.25" Type="Right"\/>.*<DynamicLabel Type="Page #"\/>/.test(xml), true);
  eq('title page paragraphs carry the tab stops', /<TitlePage>[\s\S]*<Paragraph Alignment="Center" [^>]*Type="General"><Tabstops>/.test(xml), true);
  const back = parseFdx(xml);
  eq('a file with settings reads back the same script and title page', [shape(back.blocks), back.meta.title, back.meta.author], [shape(blocks.map((b) => ({ ...b, text: b.type === 'transition' || b.type === 'character' ? b.text.toUpperCase() : b.text }))), 'Dům', 'Petr']);
  eq('the header and settings are no paragraphs of the script', back.blocks.length, blocks.length);
}

// ---- the title page's places held by empty paragraphs (#622, D-221)
{
  const xmlOf = (m: Partial<ReturnType<typeof emptyMeta>>) => toFdx({ ...emptyMeta(), ...m }, [{ id: 's', type: 'scene', text: 'INT. A' }]);
  const page = (m: Partial<ReturnType<typeof emptyMeta>>) =>
    [.../<TitlePage>([\s\S]*)<\/TitlePage>/.exec(xmlOf(m))![1].matchAll(/<Paragraph Alignment="(\w+)"[^>]*>.*?<Text>(.*?)<\/Text>/g)].map((x) => ({ align: x[1], text: x[2] }));
  const at = (rows: { text: string }[], t: string) => rows.findIndex((r) => r.text === t);
  const used = (rows: { text: string }[]) => rows.reduce((n, r) => n + textLines(r.text, 60), 0);
  const full = { title: 'Dům', subtitle: 'Drama', credit: 'Scénář', author: 'Eva', source: 'Podle povídky', contact: 'Praha\n123', contactR: 'Agentura', draftDate: '1. 2. 2026' };
  const rows = page(full);
  eq('#622: the title a third down the page, the rest under it as printed', ['Dům', 'Drama', 'Scénář', 'Eva', 'Podle povídky'].map((t) => at(rows, t)), [14, 16, 21, 23, 25]);
  eq('#622: the right contact, the date and the left contact at the bottom', [at(rows, 'Agentura'), at(rows, '1. 2. 2026'), at(rows, 'Praha'), at(rows, '123'), rows.length], [46, 48, 50, 51, 52]);
  eq('#622: the bottom fits both papers (the file does not say which one)', (['letter', 'a4'] as const).map((s) => rows.length <= linesPerPage(s)), [true, true]);
  eq('#622: aligned as before', rows.filter((r) => r.text).map((r) => r.align), ['Center', 'Center', 'Center', 'Center', 'Center', 'Right', 'Right', 'Left', 'Left']);
  // Every paragraph is exactly one line.
  eq('#622: no space of their own', (/<TitlePage>[\s\S]*<\/TitlePage>/.exec(xmlOf(full))![0].match(/<Paragraph Alignment="\w+" FirstIndent="0\.00" Leading="Regular" LeftIndent="1\.50" RightIndent="7\.50" SpaceBefore="0" Spacing="1" StartsNewPage="No" Type="General">/g) ?? []).length, 52);
  // As printed (titlepage.css): 3.3in from the top edge, one and four lines between the fields.
  const css = readFileSync('src/styles/titlepage.css', 'utf8');
  eq('#622: the places of the printed title page', [Math.round((Number(/\.tp-center \{[^}]*top: ([\d.]+)in/.exec(css)![1]) - 1) * 6), Number(/\.tp-credit \{[^}]*var\(--line\) \* (\d)/.exec(css)![1])], [at(rows, 'Dům'), at(rows, 'Scénář') - at(rows, 'Drama') - 1]);

  eq('#622: only a title – nothing under it', page({ title: 'Dům', credit: '' }).length, 15);
  eq('#622: no title – its line stays empty, the rest where it is printed', ['Scénář', 'Eva'].map((t) => at(page({ author: 'Eva' }), t)), [19, 21]);
  eq('#622: only a contact – at the bottom', [at(page({ credit: '', contact: 'Praha' }), 'Praha'), page({ credit: '', contact: 'Praha' }).length], [51, 52]);
  eq('#622: an empty line inside a contact stays', page({ ...full, contact: 'Praha\n\n123' }).slice(-3).map((r) => r.text), ['Praha', '', '123']);

  // Long ones: always one page, no text lost; the title goes up only when it has to.
  const names = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w} ${i + 1}`).join('\n');
  const authors = page({ ...full, author: names(8, 'Autor') });
  eq('#622: more authors – the title stays, one page', [at(authors, 'Dům'), used(authors)], [14, 52]);
  const long = page({ ...full, contact: names(25, 'Řádek') });
  eq('#622: a long contact – the title up, one page, the contact whole', [at(long, 'Dům'), used(long), long.filter((r) => /^Řádek/.test(r.text)).length], [10, 52, 25]);
  eq('#622: …a line between the two blocks', long[at(long, 'Agentura') - 1].text, '');
  const packed = page({ ...full, author: names(10, 'Autor'), contact: names(30, 'Řádek') });
  eq('#622: a longer one – the empty lines inside go too', [used(packed), at(packed, 'Drama') - at(packed, 'Dům'), packed.filter((r) => r.text).length], [52, 1, 46]);
  // The last one that keeps the empty lines inside, and the first one that does not.
  const edge = [35, 36].map((n) => page({ ...full, contact: names(n, 'Řádek') }));
  eq('#622: just fits, one line more', edge.map((r) => [used(r), at(r, 'Drama') - at(r, 'Dům')]), [[52, 2], [52, 1]]);
  const left = page({ ...full, contactR: '', draftDate: '', contact: names(39, 'Řádek') });
  eq('#622: a left contact alone has no line of its own above it', [used(left), at(left, 'Drama') - at(left, 'Dům')], [52, 2]);
  const alone = page({ title: 'Dům', author: names(36, 'Autor') });
  eq('#622: no contacts – nothing kept free for them', [at(alone, 'Dům'), used(alone)], [9, 52]);
  const wrapped = page({ ...full, source: 'slovo '.repeat(40).trim() });
  eq('#622: a line wrapped over several counted as it is', [used(wrapped), wrapped.length], [52, 49]);
  const over = page({ ...full, contact: names(70, 'Řádek') });
  eq('#622: longer than a page – no text lost, no empty lines but one', [over.filter((r) => /^Řádek/.test(r.text)).length, over.filter((r) => !r.text).length], [70, 1]);

  // ---- read back into the same fields (#627, D-223)
  const ORDER = ['title', 'subtitle', 'credit', 'author', 'source', 'draftDate', 'contact', 'contactR'] as const;
  const fields = (m: Partial<ReturnType<typeof emptyMeta>>) => ORDER.map((k) => m[k] ?? '');
  // As „Importovat scénář…“ does it: over the meta of a new project.
  const back = (m: Partial<ReturnType<typeof emptyMeta>>) => fields({ ...emptyMeta(), ...parseFdx(xmlOf(m)).meta });
  const same = (name: string, m: Partial<ReturnType<typeof emptyMeta>>) => eq(`#627: ${name}`, back(m), fields({ ...emptyMeta(), ...m }));
  same('the whole title page there and back', full);
  same('contacts, authors and a source of more lines', { ...full, author: 'Eva Malá\nIvo Velký', source: 'Podle povídky\nJana Nového', contact: 'Eva Malá\n\nPraha\neva@example.com', contactR: 'Agentura Potok\n\nDlouhá 1\n+420 123 456 789' });
  same('a right contact with an empty line inside, no date', { ...full, contactR: 'Agentura Potok\n\nPraha', draftDate: '' });
  eq('#627: a date that does not read as one stays in the right contact', back({ ...full, draftDate: 'pro Evu' }).slice(5), ['', 'Praha\n123', 'Agentura\n\npro Evu']);
  eq('#627: no credit, two lines under the title: a source only when it reads as one', [back({ ...full, credit: '', subtitle: '' }).slice(0, 5), back({ ...full, credit: '', source: '' }).slice(0, 5)], [['Dům', '', '', 'Eva', 'Podle povídky'], ['Dům', 'Drama', '', 'Eva', '']]);
  same('a right contact alone is no date', { ...full, contactR: 'Agentura', draftDate: '' });
  same('a right contact whose last line is a date', { ...full, contactR: 'Agentura\n1. 2. 2026', draftDate: '' });
  same('a date alone', { ...full, contactR: '', draftDate: 'prosinec 2026' });
  same('a credit in other words', { ...full, credit: 'Napsala a nakreslila' });
  same('…and no subtitle: known by the empty lines above it', { ...full, subtitle: '', credit: 'Napsala a nakreslila', source: '' });
  same('the title moved up, no credit: the first line is the title', { title: 'Dům', credit: '', source: 'Podle povídky', contact: names(36, 'Řádek') });
  same('a subtitle that starts like a credit or a source', { ...full, subtitle: 'Podle skutečných událostí' });
  same('no title', { ...full, title: '' });
  same('a long contact, the title moved up', { ...full, contact: names(25, 'Řádek') });
  same('a page too full for empty lines', { ...full, author: names(10, 'Autor'), contact: names(30, 'Řádek') });
  same('longer than a page', { ...full, contact: names(70, 'Řádek') });
  same('too full, no credit and no title page fields but a title and authors', { title: 'Dům', credit: '', author: names(60, 'Autor') });
  same('longer than a page: a source of two lines, a title that reads as a credit', { ...full, title: 'Autorka', subtitle: '', credit: 'Napsala', source: 'Podle povídky\nJana Nového', contact: names(70, 'Řádek') });
  same('the title moved up, no title: the credit is no title', { author: 'Eva', contact: names(36, 'Řádek') });
  eq('#627: a title of two lines (one line after the import), two authors', back({ title: 'Balada\no mlýně', author: 'Eva Malá\nIvo Velký' }).slice(0, 5), ['Balada o mlýně', '', 'Scénář', 'Eva Malá\nIvo Velký', '']);
  // Every choice of filled fields. Without a credit nothing in the file says which field one line under the title is.
  const wrong: string[] = [];
  let tried = 0;
  for (let mask = 1; mask < 256; mask++) {
    const m = { ...emptyMeta(), credit: '', ...Object.fromEntries(ORDER.flatMap((k, i) => (mask & (1 << i) ? [[k, k === 'credit' ? 'Napsala' : full[k]]] : []))) };
    if (!m.credit && m.subtitle && !m.author) continue;
    if (!xmlOf(m).includes('<TitlePage>')) continue;
    tried++;
    if (JSON.stringify(back(m)) !== JSON.stringify(fields(m))) wrong.push(ORDER.filter((k) => m[k]).join('+'));
  }
  eq('#627: every choice of filled fields', [tried, wrong], [222, []]);
  // The same on a page that moves the title up, and on one with no room for empty lines.
  for (const n of [36, 70]) {
    const bad: string[] = [];
    for (let mask = 0; mask < 32; mask++) {
      const m = { ...emptyMeta(), title: 'Dům', credit: 'Napsala', contact: names(n, 'Řádek'), ...Object.fromEntries((['subtitle', 'author', 'source', 'draftDate', 'contactR'] as const).flatMap((k, i) => (mask & (1 << i) ? [[k, full[k]]] : []))) };
      if (JSON.stringify(back(m)) !== JSON.stringify(fields(m))) bad.push(ORDER.filter((k) => m[k]).join('+'));
    }
    eq(`#627: every choice of fields beside a contact of ${n} lines`, bad, []);
  }
  eq('#627: a subtitle with no credit and no author – read as the author', back({ title: 'Dům', subtitle: 'Drama', credit: '' }), ['Dům', '', '', 'Drama', '', '', '', '']);

  // Files of other programs: the empty lines and the alignment decide.
  const tp = (...ls: [string, string][]) => parseFdx(`<FinalDraft><Content/><TitlePage><Content>${ls.map(([a, t]) => `<Paragraph Alignment="${a}"><Text>${xmlText(t)}</Text></Paragraph>`).join('')}</Content></TitlePage></FinalDraft>`).meta;
  const C = 'Center';
  const R = 'Right';
  eq('#627: a subtitle under an empty line', tp([C, 'Balada'], [C, 'o mlýně'], [C, ''], [C, 'Drama'], [C, 'z hor'], [C, ''], [C, 'Written by'], [C, ''], [C, 'Olga']), { title: 'Balada o mlýně', subtitle: 'Drama z hor', credit: 'Written by', author: 'Olga' });
  eq('#627: the right block, the date in it', tp([C, 'Mlýn'], [C, 'by'], [C, 'Olga'], ['Left', 'olga@example.com'], [R, 'Agentura Potok'], [R, 'May 5, 2026'], [R, 'Praha']), { title: 'Mlýn', credit: 'by', author: 'Olga', draftDate: 'May 5, 2026', contact: 'olga@example.com', contactR: 'Agentura Potok\nPraha' });
  eq('#627: a right text above the title that is no date – in the contact', tp([R, 'Studio Potok'], [C, 'Mlýn'], [C, 'by'], [C, 'Olga'], [R, 'Agentura']), { title: 'Mlýn', credit: 'by', author: 'Olga', contact: 'Studio Potok', contactR: 'Agentura' });
  eq('#627: the same without a credit line', tp([R, 'Studio Potok'], [C, 'Mlýn'], [C, 'Olga'], [R, 'Agentura']), { title: 'Mlýn', author: 'Olga', contact: 'Studio Potok', contactR: 'Agentura' });
  eq('#627: what reads as a date', ['5. května 2026', 'December 2026', '2026', 'Final', 'First Draft', 'Druhá verze', 'Shooting Script', '12/2026', 'Blue Revisions', 'Rev. 3', 'Draft, May 2026', 'Second Draft – 5/5/2026', '3. verze – květen 2026', 'Agentura', 'Májová 2026', 'Dům 1984', 'Draft House Productions'].map((d) => tp([C, 'Mlýn'], [R, d]).draftDate ?? '–'), ['5. května 2026', 'December 2026', '2026', 'Final', 'First Draft', 'Druhá verze', 'Shooting Script', '12/2026', 'Blue Revisions', 'Rev. 3', 'Draft, May 2026', 'Second Draft – 5/5/2026', '3. verze – květen 2026', '–', '–', '–', '–']);
  eq('#622: read back word for word', [parseFdx(xmlOf({ title: 'Dům & <syn>', author: 'Eva', draftDate: '1. 2. 2026', contact: 'Praha\n\n123' })).meta], [{ title: 'Dům & <syn>', credit: 'Scénář', author: 'Eva', draftDate: '1. 2. 2026', contact: 'Praha\n\n123' }]);
  eq('#622: an empty title page still not written', ['', '  '].map((t) => xmlOf({ title: t, contact: t }).includes('TitlePage')), [false, false]);
}

// Revisions out to Final Draft (#345, D-169): the sets with their names and colours, the revised text in runs.
{
  const blocks: Block[] = [
    { id: 's', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a', type: 'action', text: 'Petr čeká u okna.' },
    { id: 'n', type: 'note', text: 'Poznámka.' },
    { id: 'c', type: 'character', text: 'Petr' },
    { id: 'd', type: 'dialogue', text: 'Kde je Jana?' },
  ];
  const rs = {
    active: false,
    current: 'r2',
    list: [
      { id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-12-01', locked: true },
      { id: 'r2', colorIndex: 2, name: 'Žlutá', date: '2026-12-02', locked: false },
    ],
    marks: { a: { m: [[0, 4, 'r1'], [11, 17, 'r2']] as [number, number, string][] }, c: { m: [[0, 4, 'r2']] as [number, number, string][] }, n: { m: [[0, 3, 'r2']] as [number, number, string][] } },
  };
  const xml = toFdx(emptyMeta(), blocks, undefined, undefined, rs);
  eq('sets: names in the project’s order (an old automatic „Žlutá“ 2nd = Růžová), the current one active', [/<Revisions ActiveSet="2"/.test(xml), (xml.match(/<Revision [^>]*Name="([^"]*)"/g) ?? []).map((x) => x.replace(/.*Name="([^"]*)".*/, '$1'))], [true, ['Modrá', 'Růžová']]);
  eq('colours as Final Draft writes them', [fdxColor('#3e8ef7'), fdxColor('nope'), xml.includes(`Color="${fdxColor('#3e8ef7')}"`)], ['#3E3E8E8EF7F7', '#FFFFFFFFFFFF', true]);
  eq('the revised text in runs of its set', xml.includes('<Text RevisionID="1">Petr</Text><Text> čeká u</Text><Text RevisionID="2"> okna.</Text>'), true);
  eq('a capitalised cue keeps its run', xml.includes('<Text RevisionID="2">PETR</Text>'), true);
  eq('a working note is not exported (nor its marks)', xml.includes('Poznámka'), false);
  const back = parseFdx(xml);
  const names = back.revisions?.list.map((r) => r.name);
  const ra = back.blocks.find((b) => b.text === 'Petr čeká u okna.')!;
  const marks = back.revisions?.marks[ra.id]?.m.map(([s, e, r]) => [s, e, back.revisions!.list.find((x) => x.id === r)?.name]);
  eq('round trip: the sets, their colours by the Czech names and the marks', [names, back.revisions?.list.map((r) => r.color?.name), marks], [['Modrá', 'Růžová'], ['Modrá', 'Růžová'], [[0, 4, 'Modrá'], [11, 17, 'Růžová']]]);
  eq('an earlier set current: it is the active one', /<Revisions ActiveSet="1"/.test(toFdx(emptyMeta(), blocks, undefined, undefined, { ...rs, current: 'r1' })), true);
  // Bold „čeká u okna“ (5–16) over the revised „Petr“ (0–4) and „ okna.“ (11–17): both in the runs, and back.
  const both = toFdx(emptyMeta(), blocks, undefined, new Map([['a', [{ s: 5, e: 16, k: 'bold' as const }]]]), rs);
  eq('formatting and revisions together: a run per piece of both', both.includes('<Text RevisionID="1">Petr</Text><Text> </Text><Text Style="Bold">čeká u</Text><Text Style="Bold" RevisionID="2"> okna</Text><Text RevisionID="2">.</Text>'), true);
  const bb = parseFdx(both);
  const ba = bb.blocks.find((b) => b.text === 'Petr čeká u okna.')!;
  eq('formatting and revisions together: both back', [bb.textMarks?.filter((m) => m.blockId === ba.id).map((m) => [m.start, m.end, m.kind]), bb.revisions?.marks[ba.id]?.m.map(([s, e]) => [s, e])], [[[5, 16, 'bold']], [[0, 4], [11, 17]]]);
  eq('no revisions: no sets, plain text', [/<Revisions/.test(toFdx(emptyMeta(), blocks)), /<Text RevisionID/.test(toFdx(emptyMeta(), blocks, undefined, undefined, { active: false, current: null, list: [], marks: {} }))], [false, false]);
}

// ---- #697: spaces, header and footer of an export; an import by Fade In
{
  const blocks: Block[] = [{ id: 's', type: 'scene', text: 'INT. A' }, { id: 'g', type: 'general', text: 'Obecný.' }, { id: 'i', type: 'image', text: 'Mapa' }, { id: 'a', type: 'action', text: 'Jde.' }];
  const xml = toFdx({ ...emptyMeta(), title: 'Dům' }, blocks);
  const spaceOf = (x: string) => /SpaceBefore="(\d+)"/.exec(x)?.[1];
  eq('#697 „General“ has no space of its own, as in Final Draft', spaceOf(/<ElementSettings Type="General">.*/.exec(xml)![0]), '0');
  const script = xml.slice(0, xml.indexOf('</Content>'));
  eq('#697 … in the script the paragraph has it', [...script.matchAll(/<Paragraph Type="([^"]+)"([^>]*)>/g)].map((m) => [m[1], spaceOf(m[2])]), [['Scene Heading', undefined], ['General', '12'], ['General', '12'], ['Action', undefined]]);
  eq('#697 … written whole, as Final Draft writes a paragraph of its own look', script.includes('<Paragraph Type="General" Alignment="Left" FirstIndent="0.00" Leading="Regular" LeftIndent="1.50" RightIndent="7.50" SpaceBefore="12" Spacing="1" StartsNewPage="No"><Text>Obecný.</Text></Paragraph>'), true);
  eq('#697 … the title page none', [.../<TitlePage>[\s\S]*<\/TitlePage>/.exec(xml)![0].matchAll(/SpaceBefore="(\d+)"/g)].every((m) => m[1] === '0'), true);
  eq('#697 … read back the same', shape(parseFdx(xml).blocks)[1], ['general', 'Obecný.']);

  const F = 'Font="Courier Final Draft" Size="12"';
  const hf = (m: Partial<ReturnType<typeof emptyMeta>>, pages?: number, revs?: Parameters<typeof toFdx>[4]) => {
    const meta = { ...emptyMeta(), title: 'Dům & les', draftDate: '2. verze', ...m };
    const x = /<HeaderAndFooter ([^>]*)>\s*<Header>(.*)<\/Header>\s*<Footer>(.*)<\/Footer>/.exec(toFdx({ ...meta, title: '' }, blocks, undefined, undefined, revs, undefined, { meta, pages }))!;
    const flat = (p: string) => p.replace(/^<Paragraph [^>]*><Tabstops>.*?<\/Tabstops>|<\/Paragraph>$/g, '').replace(new RegExp(`<Text ${F}>(.*?)</Text>`, 'g'), '$1').replace(/<DynamicLabel Type="([^"]+)"\/>/g, '[$1]').replace(/\t/g, '|');
    return [x[1].replace(/ StartingPage="1"/, ''), flat(x[2]), flat(x[3])];
  };
  const see = (first: string, h: string, f: string) => `FooterFirstPage="${first}" FooterVisible="${f}" HeaderFirstPage="${first}" HeaderVisible="${h}"`;
  eq('#697 no templates: the page number as before', hf({}), ['FooterFirstPage="Yes" FooterVisible="No" HeaderFirstPage="No" HeaderVisible="Yes"', '||[Page #].', '']);
  eq('#697 left, centre, right; first page', hf({ hdrL: 'Moje záhlaví', hdrC: '{{title}}', hdrR: 'Strana {{ PG }}/{{pages}}', ftrL: 'Moje zápatí', ftrR: '{{draft}}', hfFirst: '1' }, 26), [see('Yes', 'Yes', 'Yes'), 'Moje záhlaví|Dům &amp; les|Strana [Page #]/26', 'Moje zápatí||2. verze']);
  eq('#697 only a footer: no header, not on the first page', hf({ ftrC: '{{date}}' }), [see('No', 'No', 'Yes'), '', '|[Date]']);
  const rs = { active: false, current: 'r', list: [{ id: 'r', colorIndex: 1, name: 'Modrá', date: '', locked: false }], marks: {} } as unknown as Parameters<typeof toFdx>[4];
  eq('#697 the revision; line breaks, tabs, an unknown placeholder and markup are text', hf({ hdrL: ' {{rev}} \n a\tb ', hdrC: '<b>{{x}}' }, 1, rs), [see('No', 'Yes', 'No'), 'Modrá a b|&lt;b&gt;{{x}}', '']);
  eq('#697 a well-formed file', parseFdx(toFdx({ ...emptyMeta(), hdrL: '<&"{{pg}}', ftrR: '{{date}}' }, blocks)).blocks.length, 4);
  eq('#697 said before the export: the number of pages only', [fdxHeaderNote({ ...emptyMeta(), hdrR: '{{pg}}/{{ Pages }}' }).includes('Počet stran'), fdxHeaderNote({ ...emptyMeta(), hdrR: '{{pg}}' }), fdxHeaderNote(emptyMeta())], [true, '', '']);
}
{
  const read = (body: string, title = '') => parseFdx(`<FinalDraft><Content>${body}</Content>${title ? `<TitlePage><Content>${title}</Content></TitlePage>` : ''}</FinalDraft>`);
  const p = (t: string, attrs = 'Type="Action"') => `<Paragraph ${attrs}><Text>${t}</Text></Paragraph>`;
  const mid = 'Type="Action" Alignment="Center"';
  eq('#697 a centred name of an act', shape(read(p('PRVNÍ  AKT', mid) + p('ACT TWO', 'Type="General" Alignment="Center"') + p('KONEC AKTU', mid) + p('TEASER', mid)).blocks).map((x) => x[0]), ['act', 'act', 'act', 'act']);
  eq('#697 … no act: not centred, another text, another type', shape(read(p('PRVNÍ AKT') + p('Balancing act', mid) + p('THE END', mid) + p('ACT TWO', 'Type="Dialogue" Alignment="Center"')).blocks).map((x) => x[0]), ['action', 'action', 'action', 'dialogue']);
  const empty = '<Paragraph Type="General"/>';
  eq('#697 empty paragraphs at the end are left out, inside they stay', shape(read(p('A') + empty + p('B') + empty + p(' ') + empty).blocks), [['action', 'A'], ['general', ''], ['action', 'B']]);
  eq('#697 … not the only one, not an empty scene', [read(empty + empty).blocks.length, read(p('A') + '<Paragraph Type="Scene Heading"/>').blocks.length], [1, 2]);
  const noted = read(p('A') + '<Paragraph Type="General"><ScriptNote><Paragraph><Text>Pozor</Text></Paragraph></ScriptNote></Paragraph>' + empty);
  eq('#697 … nor one with a note', [noted.blocks.length, noted.scriptNotes?.[0].blockId === noted.blocks[1].id], [2, true]);
  const row = (t: string, more = '', size = 12) => `<Paragraph Alignment="Center" ${more}><Text Size="${size}">${t}</Text></Paragraph>`;
  const by = row('Napsala') + row('Jana Nováková');
  const tp = (rows: string) => { const m = read('', rows).meta; return [m.title, m.subtitle ?? '', m.author]; };
  eq('#697 the subtitle: smaller letters, a space above it', [tp(row('Můj film', '', 24) + row('Příběh z hor') + by), tp(row('Můj film') + row('Příběh z hor', 'SpaceBefore="12"') + by)], [['Můj film', 'Příběh z hor', 'Jana Nováková'], ['Můj film', 'Příběh z hor', 'Jana Nováková']]);
  eq('#697 … in doubt one title', tp(row('Můj film') + row('Příběh z hor') + by)[0], 'Můj film Příběh z hor');
  const even = (...l: [string, number?][]) => { const m = read('', l.map(([t, size]) => row(t, 'SpaceBefore="12"', size)).join('')).meta; return [m.title, m.subtitle, m.credit, m.author, m.source]; };
  eq('#707 every line equally apart: the second one is the subtitle', even(['TR21-fade'], ['Podtitul zkoušky'], ['Scénář'], ['Jana Nováková'], ['Podle románu Hory']), ['TR21-fade', 'Podtitul zkoušky', 'Scénář', 'Jana Nováková', 'Podle románu Hory']);
  // Fade In writes the space into .fdx as empty paragraphs.
  const page = ['', '', 'TR21-fade', 'Podtitul zkoušky', 'Scénář', 'Jana Nováková', 'Podle románu Hory'];
  eq('#707 … with an empty paragraph between every two', (() => { const m = read('', page.map((t) => row(t, 'SpaceBefore="0"')).join(row('', 'SpaceBefore="0"'))).meta; return [m.title, m.subtitle, m.credit, m.author, m.source]; })(), page.slice(2));
  eq('#707 empty paragraphs and a heading above the title', tp(['', 'Scénář', 'Můj film', 'Příběh z hor', 'Napsala', 'Jana Nováková'].map((t) => row(t, 'SpaceBefore="12"')).join('')), ['Můj film', 'Příběh z hor', 'Jana Nováková']);
  eq('#707 smaller letters above a credit in those of the title', [even(['Můj film'], ['Příběh z hor', 9], ['written by'], ['Jana Nováková']), (() => { const m = read('', row('Můj film') + row('Příběh z hor', '', 9) + row('written by') + row('Jana Nováková')).meta; return [m.title, m.subtitle, m.credit, m.author, m.source]; })()], Array(2).fill(['Můj film', 'Příběh z hor', 'written by', 'Jana Nováková', undefined]));
  const authors = (...l: string[]) => { const m = read('', row('Dům') + row('') + row('Napsali') + l.map((t) => row(t)).join('')).meta; return [m.author, m.source ?? '']; };
  eq('#697 more authors, each on a line', [authors('Jan Novák', 'Eva Malá', 'JAN VAN DYK'), authors('Jan Novák', 'a', 'Eva Malá', 'Petr Kos'), authors('Jan Novák,', 'Eva Malá')], [['Jan Novák\nEva Malá\nJAN VAN DYK', ''], ['Jan Novák a Eva Malá\nPetr Kos', ''], ['Jan Novák,\nEva Malá', '']]);
  eq('#697 … no author: a source, a sentence, one word, behind an empty line', [authors('Jan Novák', 'Podle románu Evy Malé'), authors('Jan Novák', 'Dramatická fakulta'), authors('Jan Novák', 'Praha'), authors('Jan Novák', '', 'Eva Malá'), authors('Jan Novák', 'Režie Petr Kos'), authors('Jan Novák', 'From The Novel')].map((x) => x[0]), Array(6).fill('Jan Novák'));
  const left = row('Eva Malá').replace('Center', 'Left');
  eq('#697 … nor in another column, nor under a name on the line of the credit', [read('', row('Dům') + row('Napsali') + row('Jan Novák') + left).meta.author, read('', row('Dům') + row('Written by Jana Nováková') + row('Eva Malá')).meta.author], ['Jan Novák', 'Jana Nováková']);
  const line = (credit: string, second: string, more = '') => read('', row('Dům') + row(credit) + row('Jan Novák') + row(second, more)).meta.author;
  eq('#697 … nor a company, a place, a version, another profession, the rights', ['Barrandov Studio', 'Česká Televize', 'Shooting Script', 'DRUHÁ VERZE', 'Copyright Jan Dvořák', 'Producent Petr Malý', 'Revisions By Eva Malá', 'All Rights Reserved', 'Nové Město', 'Napsala Eva Malá', 'Pilot Episode', 'Epizoda První', 'Registered WGA', 'Střih Petr Kos', 'The Long Road', 'Režie Petr Kos'.normalize('NFD')].map((l) => line('Napsali', l)), Array(16).fill('Jan Novák'));
  eq('#697 … nor under a credit of one, nor with a space above', [line('Napsal', 'Eva Malá'), line('Scénář napsala:', 'Eva Malá'), line('Autor', 'Eva Malá'), line('Napsali', 'KAREL ČAPEK', 'SpaceBefore="60"'), line('Written by', 'Eva Malá')], ['Jan Novák', 'Jan Novák', 'Jan Novák', 'Jan Novák', 'Jan Novák\nEva Malá']);
  eq('#697 … a name with a word like those, a letter and its accent apart', ['Petra Školoudová', 'Tim Story', 'Nguyen The Anh', 'Jean du Pont', 'Eva Mala\u0301'].map((l) => line('Written by', l)?.split('\n').length), [2, 2, 2, 2, 2]);
  eq('#697 … under „Napsali“ with a name on its line', ['Napsali Eva Malá', 'Napsali: Eva Malá', 'Scénář napsali: Eva Malá'].map((c) => read('', row('Dům') + row(c) + row('Petr Novák')).meta.author), Array(3).fill('Eva Malá\nPetr Novák'));
  const sb = 'SpaceBefore="12"';
  eq('#697 a title of two lines stays one between empty rows', [tp(row('', sb) + row('', sb) + row('CESTA DO', sb) + row('HLUBIN', sb) + row('', sb) + row('Napsala', sb) + row('Jana Nováková', sb)), tp(row('Cesta do', sb) + row('Hlubin země', sb) + row('', sb) + row('Napsala', sb) + row('Jana Nováková', sb)), tp(row('Dům', sb) + row('Na kopci', sb) + row(' ') + row('Napsala', sb) + row('Jana Nováková', sb)), tp(row('Dům', '', 24) + row(' na kopci', 'SpaceBefore="24"', 24) + by)].map((x) => x.slice(0, 2)), [['CESTA DO HLUBIN', ''], ['Cesta do Hlubin země', ''], ['Dům Na kopci', ''], ['Dům na kopci', '']]);
  const starred = read(p('A') + '<Paragraph Type="Action"><Text RevisionID="1"> </Text></Paragraph>');
  eq('#697 … its revision mark goes with it', [starred.blocks.length, Object.keys(starred.revisions?.marks ?? {})], [1, []]);
  const t = cpuMs();
  read('', `<Paragraph Alignment="Center"><Text>${'\n'.repeat(190_000)}</Text></Paragraph>`.repeat(50));
  toFdx({ ...emptyMeta(), title: 'x'.repeat(100_000), hdrL: '{{title}}'.repeat(100_000) }, []);
  read('', Array.from({ length: 50_000 }, (_, i) => row(i % 2 ? 'Jan Novák' : 'JAN', 'SpaceBefore="12"')).join(''));
  read(empty.repeat(100_000));
  eq('#697 a hostile title page and end quickly', cpuMs() - t < 6000, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
