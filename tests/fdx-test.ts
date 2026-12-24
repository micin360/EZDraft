// Final Draft XML (#177, D-122): mapping, title page, scene numbers, round trip, the safe XML reader
// (no DTD / entities, limits, malformed files), export escaping.
import { fdxColor, FDX_LIMITS, FdxError, importNote, looksLikeFdx, parseFdx, parseXml, toFdx, xmlText } from '../src/fdx';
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
  const some = parseFdx(doc(['1', null, '3']));
  eq('some numbered: not locked', [some.sceneLock, some.numbered, some.scenes], [null, 2, 3]);
  eq('some numbered: told', importNote(some), 'Čísla scén ze souboru mělo 2 z 3 scén – čísla nejsou zamčená, scény se číslují 1, 2, 3 …');
  const dup = parseFdx(doc(['1', '1']));
  eq('duplicate numbers: not locked, told', [dup.sceneLock, importNote(dup)?.includes('opakovala')], [null, true]);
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
  eq('no credit: title and author', rt({ title: 'Dům', credit: '', author: 'Petr' }), { title: 'Dům', author: 'Petr' });
  eq('a title starting with "By" stays a title', rt({ title: 'By the Sea', credit: '' }), { title: 'By the Sea' });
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
  // „General“ in the script has a line before it – here every paragraph is exactly one line.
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

  // Read back: the same as from the lines with text alone.
  const lean = (x: string) => x.replace(/ {6}<Paragraph [^>]*>(?:(?!<\/Paragraph>).)*<Text><\/Text><\/Paragraph>\n/g, '');
  for (const [name, m] of [['full', full], ['no title', { author: 'Eva' }], ['contacts only', { credit: '', contact: 'Praha\n123' }], ['long', { ...full, contact: names(25, 'Řádek') }]] as const) {
    const x = xmlOf(m);
    eq(`#622: read back the same as without the empty paragraphs (${name})`, [x.length > lean(x).length, parseFdx(x).meta], [true, parseFdx(lean(x)).meta]);
  }
  eq('#622: read back word for word', [parseFdx(xmlOf({ title: 'Dům & <syn>', author: 'Eva', draftDate: '1. 2. 2026', contact: 'Praha\n\n123' })).meta], [{ title: 'Dům & <syn>', credit: 'Scénář', author: 'Eva', draftDate: '1. 2. 2026', contact: 'Praha\n123' }]);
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
