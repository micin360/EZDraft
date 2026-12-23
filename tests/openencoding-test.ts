// Import and export texts (#508, #509): the FDX export's notice takes the right form for 1, 2 and 5 pictures
// (notes, footnotes); a screenplay in Windows-1250 opened through Soubor › Otevřít… reads as through
// Importovat scénář… – one recognition of the encoding for both.
import './offline-setup';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fdxLeftOut } from '../src/fdx';
import { decodeText as importDecode } from '../src/scriptimport';
import { decodeText } from '../src/textdecode';
import { fileText, isProjectName } from '../src/fileio';
import { pluralForm } from '../src/plural';
import { pluralForm as statusForm } from '../src/workspacestatus';
import type { Block, ElementType } from '../src/types';
import { helpTopics } from '../src/helptopics';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const blocks = (type: ElementType, n: number): Block[] => Array.from({ length: n }, (_, i) => ({ id: `${type}${i}`, type, text: type === 'note' ? 'n' : '' }));

// ---- #508: the FDX notice
{
  const pics = [1, 2, 5].map((n) => fdxLeftOut(blocks('image', n)));
  eq('1 picture', pics[0], 'Obrázek ve scénáři se do FDX nepřenáší – na jeho místě je řádek „[Obrázek: popisek]“; obrázek zůstává v projektu a v PDF.');
  eq('2 pictures', pics[1], '2 obrázky ve scénáři se do FDX nepřenášejí – na jejich místě je řádek „[Obrázek: popisek]“; obrázky zůstávají v projektu a v PDF.');
  eq('5 pictures', pics[2], '5 obrázků ve scénáři se do FDX nepřenáší – na jejich místě je řádek „[Obrázek: popisek]“; obrázky zůstávají v projektu a v PDF.');
  eq('working notes: 1, 4, 5', [1, 4, 5].map((n) => fdxLeftOut(blocks('note', n))), [
    'Pracovní poznámka se do FDX nepřenáší (Final Draft ji nezná) – zůstává v projektu a v exportu Fountain.',
    '4 pracovní poznámky se do FDX nepřenášejí (Final Draft je nezná) – zůstávají v projektu a v exportu Fountain.',
    '5 pracovních poznámek se do FDX nepřenáší (Final Draft je nezná) – zůstávají v projektu a v exportu Fountain.',
  ]);
  eq('the forms are one function (also from the workspace status)', [pluralForm(2, 'a', 'b', 'c'), statusForm === pluralForm], ['b', true]);
}

// ---- #509: Windows-1250 through Otevřít… as through Importovat scénář…
{
  // „INT. ŠKOLA - DEN“ and „Žluťoučký kůň.“ in Windows-1250.
  const cp: Record<string, number> = { Š: 0x8a, Ž: 0x8e, ť: 0x9d, č: 0xe8, ý: 0xfd, ů: 0xf9, ň: 0xf2 };
  const text = 'INT. ŠKOLA - DEN\n\nŽluťoučký kůň.\n';
  const bytes = new Uint8Array([...text].map((c) => cp[c] ?? c.charCodeAt(0)));
  const file = (name: string, b: Uint8Array) => Object.assign(new Blob([b as Uint8Array<ArrayBuffer>]), { name });
  const opened = await fileText(file('scena.txt', bytes));
  eq('Otevřít… (browser): Czech read right', opened, text);
  eq('… the same text as Importovat scénář…', [opened === importDecode(bytes), importDecode === decodeText], [true, true]);
  eq('… a .fountain too', await fileText(file('scena.fountain', bytes)), text);
  const utf8 = new TextEncoder().encode('{"a":"Žluť"}');
  eq('a project (.json) stays UTF-8 text', [await fileText(file('p.json', utf8)), isProjectName('C:/x/P.JSON'), isProjectName('a.txt')], ['{"a":"Žluť"}', true, false]);
  // The desktop paths read bytes and decode them the same way (the fs plugin can't run in Node).
  const src = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
  const store = src('store.ts');
  eq('desktop: opening and checking a screenplay decode its bytes', [(store.match(/if \(!opensAsProjectFile\(file\)\) return readScriptText\(path\);/g) ?? []).length, store.includes('return decodeText(await readFile(path));')], [2, true]);
  const io = src('fileio.ts');
  eq('desktop: a version from a file and a recent file too', [io.includes('const content = await readPathText(path);'), io.includes('content: await readPathText(path)'), io.includes('decodeText(await readFile(path))')], [true, true, true]);
  eq('browser: Otevřít… uses fileText', src('main.ts').includes('content: await fileText(f)'), true);
}

// ---- #509 point 2 (D-153): the help says how a centred Fountain line comes in
eq('help: a centred Fountain line is an act or an action', helpTopics([], false).find((t) => t.id === 'saving')?.lines.some((l) => l.includes('vystředěný řádek (>text<)') && l.includes('jinak jako Akce bez zarovnání')), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
