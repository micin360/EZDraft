// #659: a damaged or unfinished project file is said in Czech (the browser's words only in the console), a readable
// file of something else has its own sentence; an answer of Drive that is no JSON is never called a damaged file.
import './dom-setup';
import 'fake-indexeddb/auto';
import { readProjectFile } from './css-util';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { damagedFileText, DAMAGED_COPY, DAMAGED_FILE, DAMAGED_VERSION, fromDrive } = await import('../src/neterror');
const { errText } = await import('../src/local/access');
const { isNetworkError } = await import('../src/local/connectivity');
const { NOT_A_PROJECT, normalizeProject } = await import('../src/types');
const { BranchView } = await import('../src/branchview');
const { SeasonView } = await import('../src/seasonview');
const { VersionsDialog } = await import('../src/versionsview');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); // the test window says offline
const logged: unknown[] = [];
console.warn = (...a: unknown[]) => void logged.push(a[1]);
const failure = (f: () => unknown): unknown => {
  try {
    f();
  } catch (e) {
    return e;
  }
  return null;
};

eq('the sentence', DAMAGED_FILE, 'Soubor je poškozený nebo neúplný, a tak ho nejde otevřít. Zkuste jeho starší verzi, zálohu z úvodní stránky nebo kopii na Google Disku.');
for (const bad of ['', '{', '{"a"', '{"a":1,', '[1', '{"a":"x', '<html>', 'undefined', '{a:1}', '{"a":"\n"}', '{"a":-}', '{"a":"\\q"}', '{} x']) {
  const e = failure(() => JSON.parse(bad));
  logged.length = 0;
  eq(`cut short or damaged ${JSON.stringify(bad)}: in Czech, the raw text in the console`, [errText(e), logged.length === 1 && logged[0] === e], [DAMAGED_FILE, true]);
}
for (const m of ['JSON Parse error: Unexpected EOF', 'JSON.parse: unexpected end of data at line 1 column 1 of the JSON data', 'Unexpected end of JSON input']) eq(`Safari, Firefox, Edge: ${m}`, errText(new SyntaxError(m)), DAMAGED_FILE);
for (const other of ['null', '5', '[]', '{}', '{"format":"aidraft","blocks":{}}']) eq(`readable, but no project: ${other}`, errText(failure(() => normalizeProject(JSON.parse(other)))), NOT_A_PROJECT);

eq('another error stays as it is', [errText(new SyntaxError('Invalid regular expression: /(/: Unterminated group')), errText(new Error('Unexpected end of JSON input'))], ['Invalid regular expression: /(/: Unterminated group', 'Unexpected end of JSON input']);
{
  const e = failure(() => JSON.parse('<html>'));
  eq('an answer of Drive that is no JSON: no damaged file', [errText(fromDrive(e)), damagedFileText(e)], ['Google Disk poslal odpověď, které aplikace nerozumí. Zkontrolujte připojení k internetu a zkuste to znovu.', null]);
  logged.length = 0;
  errText(e);
  eq('… its raw text in the console', logged, [e]);
  const safari = Object.assign(new Error('The string did not match the expected pattern.'), { name: 'SyntaxError' });
  eq('… nor Safari’s words for it', errText(fromDrive(safari)).startsWith('Google Disk poslal odpověď'), true);
  eq('… the retries decide as before', isNetworkError(e), false);
}

// ---- a file picked for a branch, an episode, a season
for (const [content, want] of [['{"blocks":[', DAMAGED_FILE], ['{"x":1}', 'Vybraný soubor není projekt EZDraftu.']]) {
  const said: string[] = [];
  const host = { refused: () => false, pickFile: async () => ({ content, key: 'k' }), project: () => ({ season: { id: 's' }, episode: { sid: 's', eid: 'e' } }) };
  const self = { host, busy: false, say: (t: string) => void said.push(t), report: (t: string) => void said.push(t) };
  await BranchView.prototype.mergeRecord.call(self as never, null);
  await SeasonView.prototype.findEpisode.call(self as never, 'e');
  await SeasonView.prototype.findSeason.call(self as never);
  eq(`a file picked for a branch, an episode, a season: ${content}`, said, [want, want, want]);
}

// ---- a version on the device and on Drive compared with the script; gone is another thing than damaged
{
  type Compare = { compare(v: unknown, b: unknown): Promise<void>; compareDrive(f: unknown, b: unknown): Promise<void> };
  const compare = VersionsDialog.prototype as unknown as Compare;
  const run = async (content: string | null) => {
    const said: string[] = [];
    const box = document.createElement('div');
    box.className = 'ver-diff';
    document.body.append(box);
    const self = { detail: document.body, selected: 'k', host: { read: async () => (content === null ? null : { content }) }, say: (t: string) => void said.push(t) };
    await compare.compare.call(self, { key: 'k' }, {});
    if (content !== null) {
      const f = { fileId: 'f' };
      await compare.compareDrive.call({ ...self, selected: 'drv:f', driveText: async () => content }, f, {});
    }
    box.remove();
    return said;
  };
  eq('a damaged version', [DAMAGED_VERSION, await run('{"blocks":[')], ['Verze je poškozená nebo neúplná, a tak ji nejde přečíst. Zkuste jinou verzi nebo zálohu, tuhle si můžete stáhnout jako soubor.', [DAMAGED_VERSION, DAMAGED_VERSION]]);
  eq('a version that is no project', await run('{"x":1}'), ['Verzi se nepodařilo přečíst jako projekt.', 'Verzi z Google Disku se nepodařilo přečíst jako projekt.']);
  eq('a version gone', await run(null), ['Verzi se nepodařilo přečíst – možná ji mezitím smazalo jiné okno.']);
  eq('a damaged copy', DAMAGED_COPY, 'Kopie je poškozená nebo neúplná, a tak ji nejde otevřít. Zkuste jinou kopii, verzi nebo zálohu, tuhle si můžete stáhnout jako soubor.');
  const main = readProjectFile('src/main.ts');
  eq('main.ts: copies kept on the device, a version restored', [(main.match(/return damagedFileText\(e, DAMAGED_COPY\) \?\? '(Kopii|Obsah) se nepodařilo přečíst/g) ?? []).length, /return damagedFileText\(e, DAMAGED_VERSION\) \?\? 'Verzi se nepodařilo přečíst jako projekt – stáhněte/.test(main)], [2, true]);
}
eq('main.ts: a file imported as a version', /if \(e instanceof FdxError\) return e\.message;\n\s*return damagedFileText\(e\) \?\? 'Soubor není projekt EZDraftu ani scénář Fountain nebo Final Draft\.';/.test(readProjectFile('src/main.ts')), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
