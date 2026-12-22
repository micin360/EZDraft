// The table read's logic (#336, D-163): what is read from a place and by whom (narrator / character,
// the options), going on past an element that was edited or deleted, a scene's end, sentences of a long
// paragraph, only the device's voices, the automatic voices (round the voices, then the pitches – never by
// a name), a voice chosen by hand that the device lacks, the device preferences (validated, trimmed; the
// automatic voices once given kept per project), the
// messages without a Czech voice / without voices, and the project's id `meta.pid` (kept by validation,
// never a title page field, not in a new project or an import).
import {
  autoVoices,
  nameHash,
  withMovedKey,
  withAuto,
  withoutHand,
  hasHand,
  locVoicesKey,
  withoutLocation,
  charactersOf,
  chunks,
  CHUNK_MAX,
  defaultPrefs,
  deviceVoices,
  indexAfter,
  nextItem,
  parsePrefs,
  platformOf,
  PROJECTS_MAX,
  readItem,
  resolvePick,
  speakerAt,
  voiceMessage,
  voicePool,
  withoutProject,
  withVoice,
  writePrefs,
  type VoiceInfo,
} from '../src/tableread';
import { META_KEYS, metaWithPid, newPid, newProject, normalizeProject, projectPid, type Block } from '../src/types';
import { importedProject } from '../src/scriptimport';
import { parseFountain } from '../src/fountain';
import { merge3 } from '../src/local/merge';
import { CHARS_MAX } from '../src/tableread';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const script: Block[] = [
  B('s1', 'scene', 'INT. KUCHYNĚ – DEN'),
  B('a1', 'action', 'Petr vaří kávu.'),
  B('c1', 'character', 'PETR (V.O.)'),
  B('p1', 'parenthetical', '(potichu)'),
  B('d1', 'dialogue', 'Dobré ráno.'),
  B('c2', 'character', 'JANA'),
  B('d2', 'dialogue', 'Ahoj.'),
  B('e1', 'action', '   '),
  B('t1', 'transition', 'STŘIH:'),
  B('s2', 'scene', 'EXT. ULICE – NOC'),
  B('sh', 'shot', 'DETAIL – HODINKY'),
  B('g1', 'general', 'Obecný text.'),
  B('k1', 'act', 'KONEC PRVNÍHO DĚJSTVÍ'),
  B('c3', 'character', 'petr'),
  B('d3', 'dialogue', 'Už jdu.'),
];
const defaults = { heads: true, parens: false, trans: false };
const ids = (from: number, o = defaults, stop = false) => {
  const out: string[] = [];
  let i = from;
  for (;;) {
    const it = nextItem(script, i, o, 1, stop);
    if (!it) return out;
    out.push(`${it.blockId}:${it.speaker ?? 'N'}`);
    i = it.index + 1;
  }
};

// ---- what is read and by whom
eq('defaults: headings, action, dialogue by speaker; no cue, parenthetical, transition or empty line', ids(0), [
  's1:N', 'a1:N', 'd1:PETR', 'd2:JANA', 's2:N', 'sh:N', 'g1:N', 'k1:N', 'd3:PETR',
]);
eq('options: parentheticals (narrator) and transitions on, headings off', ids(0, { heads: false, parens: true, trans: true }), [
  'a1:N', 'p1:N', 'd1:PETR', 'd2:JANA', 't1:N', 'sh:N', 'g1:N', 'd3:PETR',
]);
eq('from a cue: its dialogue first', ids(2).slice(0, 1), ['d1:PETR']);
eq('stop at the scene end: the scene only', ids(1, defaults, true), ['a1:N', 'd1:PETR', 'd2:JANA']);
eq('stop at the scene end: an act break ends it too', nextItem(script, 11, defaults, 1, true)?.blockId, 'g1');
eq('stop at the scene end: not into the act break', nextItem(script, 12, defaults, 1, true), null);
{
  // Working notes (D-165): never read, not a speaker's break, not among the characters.
  const withNotes: Block[] = [B('s1', 'scene', 'INT. X – DEN'), B('n1', 'note', 'Zkrátit?'), B('c1', 'character', 'PETR'), B('n2', 'note', 'tišeji'), B('d1', 'dialogue', 'Ahoj.'), B('n3', 'note', 'PAVEL')];
  const got: string[] = [];
  for (let it = nextItem(withNotes, 0, defaults); it; it = nextItem(withNotes, it.index + 1, defaults)) got.push(`${it.blockId}:${it.speaker ?? 'N'}`);
  eq('notes: never read; a note between a cue and its dialogue changes no speaker', got, ['s1:N', 'd1:PETR']);
  eq('notes: no characters', charactersOf(withNotes), ['PETR']);
  eq('notes: none read even with every option on', readItem(withNotes, 1, { heads: true, parens: true, trans: true }), null);
}
eq('speaker of a dialogue after a parenthetical', speakerAt(script, 4), 'PETR');
eq('no speaker past an action', speakerAt(script, 1), null);
eq('a lowercase cue is the same character', readItem(script, 14, defaults)?.speaker, 'PETR');
eq('backwards: the previous readable element', nextItem(script, 5, defaults, -1)?.blockId, 'd1');
eq('backwards from before the start: nothing', nextItem(script, -1, defaults, -1), null);
eq('backwards from past the end: the last', nextItem(script, 99, defaults, -1)?.blockId, 'd3');
eq('spoken text: one line, no invisible characters', readItem([B('x', 'action', 'A\u200b  b\n c')], 0, defaults)?.text, 'A b c');

// ---- going on while the script is edited
eq('after an element: the one after it now', indexAfter(script, 'd1', 99), 5);
eq('after a deleted element: its old place', indexAfter(script, 'gone', 6), 6);
eq('after a deleted element at the end: the end', indexAfter(script, 'gone', 99), script.length);

// ---- characters in order of their first cue, each once
eq('characters', charactersOf(script), ['PETR', 'JANA']);

// ---- sentences
eq('whole sentences together up to the limit', chunks('Jedna věta. Druhá věta! Třetí? A „čtvrtá.“ Konec', 25), ['Jedna věta. Druhá věta!', 'Třetí? A „čtvrtá.“ Konec']);
eq('a short text is one piece („INT.“ is no sentence of its own)', chunks('INT. KUCHYNĚ – DEN'), ['INT. KUCHYNĚ – DEN']);
eq('leading dots are kept', chunks('...a pak nic.', 5), ['...', 'a pak', 'nic.']);
eq('empty text: nothing', chunks('  \u200b '), []);
const long = Array.from({ length: 80 }, (_, i) => `slovo${i}`).join(' ') + '.';
const parts = chunks(long);
eq('a long sentence: pieces within the limit', parts.every((p) => p.length <= CHUNK_MAX), true);
eq('a long sentence: no word lost', parts.join(' '), long);
eq('a word longer than the limit is cut', chunks('x'.repeat(500)).map((p) => p.length), [CHUNK_MAX, CHUNK_MAX, 60]);
eq('a long sentence breaks at a comma past half the limit', chunks(`${'a '.repeat(60)}konec, ${'b '.repeat(60)}.`)[0].endsWith('konec,'), true);

// ---- voices
const V = (name: string, lang: string, localService = true, def = false): VoiceInfo => ({ voiceURI: `uri:${name}`, name, lang, localService, default: def });
const jakub = V('Microsoft Jakub', 'cs-CZ', true, true);
const zuzana = V('Zuzana', 'cs_CZ');
const david = V('David', 'en-US');
const google = V('Google čeština', 'cs-CZ', false);
eq('only the device voices (an online voice would send the text out)', deviceVoices([jakub, google, david]).map((v) => v.name), ['Microsoft Jakub', 'David']);
const cz = voicePool([david, google, zuzana, jakub], 'cs');
eq('pool: the Czech device voices, the default first', cz.pool.map((v) => v.name), ['Microsoft Jakub', 'Zuzana']);
eq('pool: Czech is there', [cz.missingLang, cz.onlineOnly], [false, false]);
const en = voicePool([david, google], 'cs');
eq('no Czech device voice: every device voice, missingLang', [en.pool.map((v) => v.name), en.missingLang], [['David'], true]);
eq('only online voices: onlineOnly, empty pool', [voicePool([google], 'cs').onlineOnly, voicePool([google], 'cs').pool.length], [true, 0]);
eq('no voices at all', [voicePool([], 'cs').onlineOnly, voicePool([], 'cs').missingLang], [false, false]);

const key = (p?: { voiceURI: string; pitch: number }) => (p ? `${p.voiceURI.slice(4)}@${p.pitch}` : '-');
const one = autoVoices([jakub], ['A', 'B', 'C']);
eq('one voice: the narrator at its own pitch', one.narrator, { voiceURI: 'uri:Microsoft Jakub', pitch: 1 });
eq('one voice: the characters told apart by pitch, never the narrator\'s', [new Set([...one.chars.values()].map((p) => p.pitch)).size, [...one.chars.values()].some((p) => p.pitch === 1)], [3, false]);
const six = ['PETR', 'JANA', 'MÁMA', 'TÁTA', 'POLICISTA', 'ČÍŠNÍK'];
eq('one voice, six characters: six pitches – all told apart while the pairs last', new Set([...autoVoices([jakub], six).chars.values()].map(key)).size, 6);
const two = autoVoices([jakub, zuzana], six);
eq('two voices: every character its own pair', new Set([...two.chars.values()].map(key)).size, 6);
const order = (names: string[]) => names.map((n) => key(autoVoices([jakub, zuzana], names).chars.get(n)));
eq('by the name, never by the place in the script: a moved character changes nothing', order(six), (() => {
  const r = autoVoices([jakub, zuzana], [...six].reverse());
  return six.map((n) => key(r.chars.get(n)));
})());
const before = autoVoices([jakub], six);
const added = autoVoices([jakub], ['AAA', ...six], before.chars);
eq('an added character (the open project keeps the given pairs): no other voice changes', six.map((n) => key(added.chars.get(n))), six.map((n) => key(before.chars.get(n))));
eq('…and the added one gets a pair of its own', !!added.chars.get('AAA'), true);
const many = autoVoices([jakub], Array.from({ length: 20 }, (_, i) => `C${i}`));
const uses = [...many.chars.values()].reduce((m, p) => m.set(key(p), (m.get(key(p)) ?? 0) + 1), new Map<string, number>());
eq('more characters than pairs: spread evenly (never none)', [[...many.chars.values()].every((p) => !!p.voiceURI), Math.max(...uses.values()) - Math.min(...uses.values()) <= 1, uses.size], [true, true, 6]);
eq('the same name: the same pair on every device (FNV-1a – a fixed value, never per device)', [nameHash('a'), nameHash('PETR') === nameHash('JANA')], [0xe40c292c, false]);
eq('a kept pair the voices no longer have: given anew', key(autoVoices([zuzana], ['PETR'], new Map([['PETR', { voiceURI: 'uri:Gone', pitch: 1 }]])).chars.get('PETR')) !== 'Gone@1', true);
eq('no voices: nobody gets one', [autoVoices([], ['A']).narrator, autoVoices([], ['A']).chars.size], [null, 0]);

eq('a hand-chosen voice the device has: kept', resolvePick({ voiceURI: 'uri:Zuzana', pitch: 0.8 }, { voiceURI: 'uri:Microsoft Jakub', pitch: 1 }, [jakub, zuzana]), { voiceURI: 'uri:Zuzana', pitch: 0.8 });
eq('a hand-chosen voice the device lacks: the automatic voice, its pitch kept', resolvePick({ voiceURI: 'uri:Other', pitch: 0.8 }, { voiceURI: 'uri:Microsoft Jakub', pitch: 1 }, [jakub]), { voiceURI: 'uri:Microsoft Jakub', pitch: 0.8 });
eq('none by hand: the automatic', resolvePick(undefined, { voiceURI: 'uri:Microsoft Jakub', pitch: 1.25 }, [jakub]), { voiceURI: 'uri:Microsoft Jakub', pitch: 1.25 });

// ---- messages
eq('Czech voice: no message', voiceMessage(cz, 'windows'), null);
const m1 = voiceMessage(en, 'windows');
eq('no Czech voice: reads anyway, names the voice and where to add a Czech one', [m1?.blocking, /není český hlas.*„David“ \(en-US\).*Windows: Nastavení → Čas a jazyk → Řeč/.test(m1?.text ?? '')], [false, true]);
{
  const enPool = voicePool([jakub, david], 'en');
  eq('an English script (#303): the English voices', [enPool.pool.map((v) => v.name), voiceMessage(enPool, 'windows', true, 'en')], [['David'], null]);
  const m = voiceMessage(voicePool([jakub], 'en'), 'mac', true, 'en');
  eq('an English script without an English voice: names the language and where to add it', [m?.blocking, /není anglický hlas \(jazyk scénáře\).*„Microsoft Jakub“.*Spravovat hlasy → Angličtina/.test(m?.text ?? '')], [false, true]);
}
eq('no voices: blocking, says why', [voiceMessage(voicePool([], 'cs'), 'mac')?.blocking, /nejsou žádné hlasy.*macOS/.test(voiceMessage(voicePool([], 'cs'), 'mac')?.text ?? '')], [true, true]);
eq('online voices only: blocking, says they are not used', [voiceMessage(voicePool([google], 'cs'), 'other')?.blocking, /jen online hlasy.*nepoužívá/.test(voiceMessage(voicePool([google], 'cs'), 'other')?.text ?? '')], [true, true]);
eq('no Web Speech API: blocking', voiceMessage(cz, 'windows', false)?.blocking, true);
eq('platforms', [
  platformOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/159.0.0.0'),
  platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'),
  platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5),
  platformOf('Mozilla/5.0 (Linux; Android 14)'),
  platformOf('Mozilla/5.0 (X11; Linux x86_64)'),
], ['windows', 'mac', 'ios', 'android', 'other']);

// ---- device preferences
eq('defaults: rate 1, next scene on, headings on, parentheticals and transitions off', defaultPrefs(), { rate: 1, next: true, heads: true, parens: false, trans: false, projects: {} });
eq('not JSON / not an object: none (the default applies)', [parsePrefs('{'), parsePrefs('[]'), parsePrefs('null')], [undefined, undefined, undefined]);
eq('damaged values: their defaults', parsePrefs('{"rate":7,"next":"x","heads":false,"projects":{"__proto__":{"t":1,"chars":{}},"p":{"t":"x","narrator":{"voiceURI":"","pitch":1},"chars":{"A":{"voiceURI":"u","pitch":9},"B":5}}}}'), {
  rate: 1,
  next: true,
  heads: false,
  parens: false,
  trans: false,
  projects: { p: { t: 0, chars: { A: { voiceURI: 'u', pitch: 1 } } } },
});
{
  const many: Record<string, unknown> = {};
  for (let i = 0; i < CHARS_MAX + 10; i++) many[`C${i}`] = { voiceURI: 'u', pitch: 1 };
  eq('stored: at most CHARS_MAX characters per project', Object.keys(parsePrefs(JSON.stringify({ projects: { p: { t: 1, chars: many } } }))!.projects.p.chars).length, CHARS_MAX);
}
let prefs = defaultPrefs();
prefs = withVoice(prefs, 'pid1', { char: 'PETR' }, { voiceURI: 'u1', pitch: 0.8 }, 100);
prefs = withVoice(prefs, 'pid1', { narrator: true }, { voiceURI: 'u2', pitch: 1 }, 200);
eq('voices by hand per project', prefs.projects.pid1, { t: 200, narrator: { voiceURI: 'u2', pitch: 1 }, chars: { PETR: { voiceURI: 'u1', pitch: 0.8 } } });
eq('stored and read back the same', parsePrefs(writePrefs(prefs)), prefs);
eq('another project has its own (none)', prefs.projects.pid2, undefined);
let back = withVoice(prefs, 'pid1', { char: 'PETR' }, undefined, 300);
back = withVoice(back, 'pid1', { narrator: true }, undefined, 300);
eq('all automatic again: the project is forgotten', back.projects, {});
eq('„Obnovit automatické“: the project is forgotten', withoutProject(prefs, 'pid1').projects, {});
let lots = defaultPrefs();
for (let i = 0; i < PROJECTS_MAX + 5; i++) lots = withVoice(lots, `p${i}`, { char: 'A' }, { voiceURI: 'u', pitch: 1 }, i);
eq('at most PROJECTS_MAX projects, the newest kept', [Object.keys(lots.projects).length, !!lots.projects[`p${PROJECTS_MAX + 4}`], !!lots.projects.p0], [PROJECTS_MAX, true, false]);

{
  // A changed project id: the hand-chosen voices go over (when the new key has none); a deletion at a place forgets them.
  let pr = withVoice(defaultPrefs(), 'old-pid-1', { char: 'PETR' }, { voiceURI: 'u1', pitch: 0.8 }, 10, 'drive:F1');
  const moved = withMovedKey(pr, 'old-pid-1', 'new-pid-1', 20);
  eq('a changed id: the voices go over, the old entry stays (a copy may use it)', [moved.projects['new-pid-1']?.chars.PETR, !!moved.projects['old-pid-1'], moved.projects['new-pid-1']?.t], [{ voiceURI: 'u1', pitch: 0.8 }, true, 20]);
  pr = withVoice(moved, 'new-pid-1', { char: 'JANA' }, { voiceURI: 'u2', pitch: 1 }, 30);
  eq('the new key has its own: nothing goes over', withMovedKey(pr, 'old-pid-1', 'new-pid-1', 40), pr);
  eq('the place is remembered with the voices', pr.projects['new-pid-1'].l, 'drive:F1');
  eq('stored and read back with its place', parsePrefs(writePrefs(pr)), pr);
  const other = withVoice(pr, 'p-other-1', { char: 'A' }, { voiceURI: 'u', pitch: 1 }, 50, 'local:C:/x.aidraft');
  eq('deleted at a place: only the projects there forgotten', Object.keys(withoutLocation(other, 'drive:F1').projects), ['p-other-1']);
  eq('nothing there: the same object', withoutLocation(other, 'drive:none'), other);
}

{
  // The automatic voices once given are kept per project on the device (D-163).
  const m = (o: Record<string, [string, number]>) => new Map(Object.entries(o).map(([k, [u, pitch]]) => [k, { voiceURI: u, pitch }]));
  const a1 = withAuto(defaultPrefs(), 'pid-a1', m({ PETR: ['u1', 0.8], JANA: ['u2', 1] }), 10, 'drive:F9');
  eq('stored: only automatic voices, with the place', a1.projects['pid-a1'], { t: 10, l: 'drive:F9', chars: {}, auto: { PETR: { voiceURI: 'u1', pitch: 0.8 }, JANA: { voiceURI: 'u2', pitch: 1 } } });
  eq('not a hand choice', hasHand(a1.projects['pid-a1']), false);
  eq('nothing new: the same object (no write)', withAuto(a1, 'pid-a1', m({ PETR: ['u1', 0.8] }), 20, 'drive:F9'), a1);
  eq('a stored voice never overwritten (another language, a voice missing for a while)', withAuto(a1, 'pid-a1', m({ PETR: ['u7', 1.35], JANA: ['u8', 1] }), 20, 'drive:F9'), a1);
  eq('only what reading back keeps: no empty / too long voice, no other pitch', withAuto(defaultPrefs(), 'k2', m({ A: ['', 1], B: ['x'.repeat(301), 1], C: ['u', 0.75] }), 1), defaultPrefs());
  const a2 = withAuto(a1, 'pid-a1', m({ PETR: ['u1', 0.8], KAREL: ['u3', 1.25] }), 30, 'drive:F9');
  eq('a new character added, the others unchanged', [a2.projects['pid-a1'].auto, a2.projects['pid-a1'].t], [{ PETR: { voiceURI: 'u1', pitch: 0.8 }, JANA: { voiceURI: 'u2', pitch: 1 }, KAREL: { voiceURI: 'u3', pitch: 1.25 } }, 30]);
  eq('read back the same', parsePrefs(writePrefs(a2)), a2);
  const big = new Map(Array.from({ length: CHARS_MAX + 3 }, (_, i) => [`C${i}`, { voiceURI: 'u', pitch: 1 }]));
  eq('at most CHARS_MAX automatic voices', Object.keys(withAuto(defaultPrefs(), 'k1', big, 1).projects.k1.auto!).length, CHARS_MAX);
  const unsafe = new Map([['__proto__', { voiceURI: 'u', pitch: 1 }], ['constructor', { voiceURI: 'u', pitch: 1 }], ['OK', { voiceURI: 'u', pitch: 1 }]]);
  const st = withAuto(defaultPrefs(), 'k1', unsafe, 1).projects.k1?.auto ?? {};
  eq('an unsafe name never stored', [Object.keys(st), Object.getPrototypeOf(st) === Object.prototype], [['OK'], true]);
  const hand = withVoice(a2, 'pid-a1', { char: 'PETR' }, { voiceURI: 'u9', pitch: 0.7 }, 40);
  eq('a hand choice keeps the automatic voices', [hand.projects['pid-a1'].chars.PETR?.voiceURI, Object.keys(hand.projects['pid-a1'].auto!).length], ['u9', 3]);
  eq('„Obnovit automatické“: the hand choices gone, the automatic ones kept', withoutHand(hand, 'pid-a1').projects['pid-a1'], { ...a2.projects['pid-a1'], t: 40 });
  eq('the last hand choice removed: the entry stays for its automatic voices', Object.keys(withVoice(hand, 'pid-a1', { char: 'PETR' }, undefined, 50).projects['pid-a1'].auto!).length, 3);
  // A changed id: the hand-chosen voices go over also to a key that has only automatic ones.
  const both = withAuto(withVoice(defaultPrefs(), 'old-k1', { char: 'PETR' }, { voiceURI: 'u1', pitch: 0.8 }, 1), 'new-k1', m({ JANA: ['u2', 1] }), 2);
  const mv = withMovedKey(both, 'old-k1', 'new-k1', 3).projects['new-k1'];
  eq('a key with only automatic voices takes the hand ones, keeps its automatic', [mv.chars.PETR?.pitch, mv.auto?.JANA?.voiceURI], [0.8, 'u2']);
  const onlyAuto = withAuto(defaultPrefs(), 'old-k2', m({ A: ['u', 1] }), 1);
  eq('to a new key: the automatic voices go over too', withMovedKey(onlyAuto, 'old-k2', 'new-k2', 2).projects['new-k2']?.auto, { A: { voiceURI: 'u', pitch: 1 } });
  eq('deleted at a place: the automatic voices too', withoutLocation(a2, 'drive:F9').projects, {});
  eq('a place key: short, stable, different places differ', [locVoicesKey('local:C:/a.aidraft') === locVoicesKey('local:C:/a.aidraft'), locVoicesKey('local:C:/a.aidraft') !== locVoicesKey('local:C:/b.aidraft'), /^loc:[0-9a-f]{16}$/.test(locVoicesKey('x'.repeat(1500))!), locVoicesKey('x'.repeat(3000))], [true, true, true, null]);
  const many = { projects: { k: { t: 1, chars: {}, auto: Object.fromEntries(Array.from({ length: CHARS_MAX + 2 }, (_, i) => [`N${i}`, { voiceURI: 'u', pitch: 1 }])) } } };
  eq('at most CHARS_MAX automatic voices read', Object.keys(parsePrefs(JSON.stringify(many))!.projects.k.auto!).length, CHARS_MAX);
  eq('a damaged automatic voice dropped on reading', parsePrefs(JSON.stringify({ projects: { k: { t: 1, chars: {}, auto: { A: { voiceURI: 7 }, B: { voiceURI: 'u', pitch: 9 } } } } }))?.projects.k.auto, { B: { voiceURI: 'u', pitch: 1 } });
}

// ---- the project's id (meta.pid)
const p = newProject();
eq('a new project has no id', projectPid(p), null);
const pid = newPid();
eq('a new id is a valid id', projectPid({ meta: metaWithPid(p.meta, pid) }), pid);
eq('two new ids differ', newPid() === newPid(), false);
const withId = { ...p, meta: metaWithPid(p.meta, pid) };
eq('validation keeps the id (an unknown text field of meta)', projectPid(normalizeProject(JSON.parse(JSON.stringify(withId)))), pid);
eq('a damaged id is no id', projectPid({ meta: metaWithPid(p.meta, 'x y') }), null);
eq('the id is never a title page field', (META_KEYS as readonly string[]).includes('pid'), false);
eq('an import starts without an id', projectPid(importedProject({ ...parseFountain('Title: Film\npid: abcdefgh123\n\nINT. X - DEN\n'), revisions: null, scriptNotes: [] } as never)), null);

eq('a name objects inherit is no id (it keys plain objects)', ['__proto__', 'constructor', 'toString', 'hasOwnProperty'].map((n) => projectPid({ meta: metaWithPid(p.meta, n) })), [null, null, null, null]);
eq('withVoice: a name objects inherit is never a key', [withVoice(defaultPrefs(), '__proto__', { char: 'A' }, { voiceURI: 'u', pitch: 1 }, 1).projects, Object.keys(withVoice(defaultPrefs(), 'p', { char: '__proto__' }, { voiceURI: 'u', pitch: 1 }, 1).projects)], [{}, []]);
let full = defaultPrefs();
for (let i = 0; i < CHARS_MAX + 3; i++) full = withVoice(full, 'p', { char: `C${i}` }, { voiceURI: 'u', pitch: 1 }, 1);
eq('at most CHARS_MAX characters per project; a known one still changes', [Object.keys(full.projects.p.chars).length, withVoice(full, 'p', { char: 'C0' }, { voiceURI: 'v', pitch: 1 }, 2).projects.p.chars.C0.voiceURI], [CHARS_MAX, 'v']);

// Two devices made an id each (offline): the merge keeps one, never a conflict record (it keys device preferences only).
{
  const base = normalizeProject(JSON.parse(JSON.stringify(newProject())));
  const l = { ...base, meta: metaWithPid({ ...base.meta, title: 'Můj film' }, 'pid-local-0001') };
  const r = { ...base, meta: metaWithPid(base.meta, 'pid-remote-001') };
  const m = merge3(base, l, r);
  eq('merge: two ids – one kept, no conflict; the title edit kept', [projectPid(m.project), (m.project.mergeConflicts ?? []).length, m.project.meta.title], ['pid-local-0001', 0, 'Můj film']);
  const m2 = merge3(base, base, r);
  eq('merge: an id from the other side comes in', projectPid(m2.project), 'pid-remote-001');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
