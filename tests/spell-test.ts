// Spelling of the script (#303): words of a text, known words (screenplay terms, the Bible, cues, Czech
// declined names, learned words), misspellings and stepping through them, case of a replacement, the
// learned words of the device, the script's language in the existing metadata (no format change), the
// real checker (spellbook.wasm + the bundled dictionaries) and its hash, the worker client.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Block, Project } from '../src/types';
import { newProject, normalizeProject } from '../src/types';
import { SCRIPT_LANGS, scriptLang, setScriptLang } from '../src/scriptlang';
import {
  KnownWords,
  LEARNED_KEY,
  LEARNED_MAX,
  checkForm,
  cueName,
  findMisses,
  ignoreKey,
  knownWords,
  nearestMiss,
  loadLearned,
  matchCase,
  saveLearned,
  stepMiss,
  tokenize,
  withLearned,
  withoutLearned,
  wordsToCheck,
} from '../src/spell/words';
import { SpellCore, answer, ownUrl } from '../src/spell/core';
import { SpellClient, type WorkerLike } from '../src/spell/client';
import type { SpellRequest, SpellResponse } from '../src/spell/protocol';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p));

// ---------------------------------------------------------------- words
eq('tokenize: words with offsets, Czech letters, inner apostrophe', tokenize('Kůň skáče. Don’t stop!').map((t) => [t.word, t.start, t.end]), [
  ['Kůň', 0, 3],
  ['skáče', 4, 9],
  ['Don’t', 11, 16],
  ['stop', 17, 21],
]);
eq('tokenize: no single letters, codes glued to digits / underscores, addresses, e-mails', tokenize('a B12 scene_3 www.ezdraft.cz petr@ex.com ok').map((t) => t.word), ['ok']);
eq('tokenize: letters glued to digits are codes, not words (AB12, MP3, 20letý)', tokenize('AB12 MP3 20letý 3D ok').map((t) => t.word), ['ok']);
eq('tokenize: hyphenated parts are words of their own', tokenize('česko-slovenský').map((t) => t.word), ['česko', 'slovenský']);
eq('tokenize: an over-long run is no word', tokenize('x'.repeat(60) + ' slovo').map((t) => t.word), ['slovo']);
eq('checkForm: typographic apostrophe as the dictionaries write it', checkForm('don’t'), "don't");
eq('cueName: without the extension', [cueName('PETR (V.O.)'), cueName('JANA (POKRAČ.)'), cueName('KUBA ^')], ['PETR', 'JANA', 'KUBA']);

// ---------------------------------------------------------------- known words
{
  const bible = {
    entities: [
      { id: 'c1', kind: 'character', name: 'Kuba', aliases: ['KUBÍK'], description: '', category: '', images: [], updatedAt: 0 },
      { id: 'l1', kind: 'location', name: 'Hospoda U Zlatého Vola', aliases: [], description: '', category: '', images: [], updatedAt: 0 },
      { id: 'p1', kind: 'prop', name: 'Zippo', aliases: [], description: '', category: '', images: [], updatedAt: 0 },
    ],
    links: [],
  } as unknown as Project['bible'];
  const blocks = [B('s', 'INT. HOSPODA - NOC', 'scene'), B('c', 'PETR (V.O.)', 'character'), B('d', 'Kubo, pojď sem.', 'dialogue')];
  const k = knownWords(blocks, bible, ['Ezdraft'], 'cs');
  eq('known: screenplay terms', [k.has('INT'), k.has('EXT'), k.has("CONT'D"), k.has('CONT’D')], [true, true, true, true]);
  eq('known: Bible names and aliases, any case', [k.has('Kuba'), k.has('KUBA'), k.has('Kubík'), k.has('Vola'), k.has('Zippo')], [true, true, true, true, true]);
  eq('known: character cues of the script', [k.has('Petr'), k.has('PETR')], [true, true]);
  eq('known: learned words', [k.has('Ezdraft'), k.has('EZDRAFT')], [true, true]);
  eq('known: Czech declined names (capitalised, a short ending)', [k.has('Kubo'), k.has('Kubovi'), k.has('Petrovi'), k.has('PETROVI')], [true, true, true, true]);
  eq('known: not a lower-case word or a long ending, not props declined', [k.has('kubovi'), k.has('Kubovicovitz'), k.has('Zippem')], [false, false, false]);
  const en = knownWords(blocks, bible, [], 'en');
  eq('known: a declined name – at most 4 letters added to the stem', [k.has('Kubxxxx'), k.has('Kubxxxxx')], [true, false]);
  const short = knownWords([B('c', 'EVA', 'character')], undefined, [], 'cs');
  eq('known: a 3-letter name is no stem (Eva would accept „Evropa“, „Evxx“)', [short.has('Eva'), short.has('EVA'), short.has('Evxx'), short.has('Evropa')], [true, true, false, false]);
  eq('known (en): names, no Czech declension', [en.has('Kuba'), en.has('Kubovi')], [true, false]);
  eq('wordsToCheck: distinct unknown words in checker form', wordsToCheck([B('a', 'Kuba šel šel do hospody. Don’t.')], k), ['šel', 'do', 'hospody', "Don't"]);
  // Every element type is text to check – the newer ones too (D-153: Záběr, Obecný text, Nový akt).
  eq('wordsToCheck: Záběr, Obecný text and Nový akt are checked like the rest', wordsToCheck([B('s', 'DETAIL hrnku', 'shot'), B('g', 'titulek', 'general'), B('n', 'KONEC aktu', 'act')], k), ['DETAIL', 'hrnku', 'titulek', 'KONEC', 'aktu']);
}

// ---------------------------------------------------------------- misses and stepping
{
  const blocks = [B('a', 'Tohle je chiba a dalsi chiba.'), B('b', 'Vše dobře.'), B('c', 'Posledni.')];
  const k = new KnownWords('cs');
  const bad = new Set(['chiba', 'dalsi', 'Posledni']);
  const verdict = (w: string) => (w === 'neznámé' ? undefined : !bad.has(w));
  const misses = findMisses(blocks, k, verdict);
  eq('findMisses: every misspelled place, in script order', misses.map((m) => [m.index, m.start, m.word]), [
    [0, 9, 'chiba'],
    [0, 17, 'dalsi'],
    [0, 23, 'chiba'],
    [2, 0, 'Posledni'],
  ]);
  eq('findMisses: ignored words are not misses', findMisses(blocks, k, verdict, new Set(['chiba'])).map((m) => m.word), ['dalsi', 'Posledni']);
  eq('findMisses: ignoring is letter case blind (as learning)', findMisses(blocks, k, verdict, new Set([ignoreKey('CHIBA'), ignoreKey('posledni')])).map((m) => m.word), ['dalsi']);
  eq('nearestMiss: found again after an edit – the nearest occurrence, not a skipped earlier one', [nearestMiss(misses, { blockId: 'a', word: 'chiba', start: 25 })?.start, nearestMiss(misses, { blockId: 'a', word: 'chiba', start: 8 })?.start], [23, 9]);
  eq('nearestMiss: gone (another element, another word, far away)', [nearestMiss(misses, { blockId: 'b', word: 'chiba', start: 9 }), nearestMiss(misses, { blockId: 'a', word: 'jiné', start: 9 }), nearestMiss(misses, { blockId: 'a', word: 'chiba', start: 200 })], [null, null, null]);
  eq('findMisses: a word not checked yet is never marked', findMisses([B('x', 'neznámé')], k, verdict), []);
  eq('stepMiss: next from a place (one starting there counts)', [stepMiss(misses, { index: 0, offset: 0 }, 1), stepMiss(misses, { index: 0, offset: 9 }, 1), stepMiss(misses, { index: 0, offset: 10 }, 1), stepMiss(misses, { index: 1, offset: 0 }, 1)], [0, 0, 1, 3]);
  eq('stepMiss: next round the end', stepMiss(misses, { index: 2, offset: 1 }, 1), 0);
  eq('stepMiss: previous, round the start', [stepMiss(misses, { index: 0, offset: 23 }, -1), stepMiss(misses, { index: 0, offset: 0 }, -1)], [1, 3]);
  eq('stepMiss: none', stepMiss([], { index: 0, offset: 0 }, 1), -1);
}

eq('matchCase: all caps, capitalised, lower', [matchCase('HOSPDA', 'hospoda', 'cs'), matchCase('Hospda', 'hospoda', 'cs'), matchCase('hospda', 'hospoda', 'cs'), matchCase('Iphone', 'iPhone', 'en')], ['HOSPODA', 'Hospoda', 'hospoda', 'iPhone']);

// ---------------------------------------------------------------- learned words (this device)
{
  const mem = new Map<string, string>();
  const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  let list = withLearned([], 'Kuba');
  list = withLearned(list, 'kuba');
  list = withLearned(list, 'Ezdraft');
  eq('learned: once (letter case ignored), the newest last', list, ['kuba', 'Ezdraft']);
  eq('learned: saved and loaded back (restart)', [saveLearned(st, list), loadLearned(st)], [true, ['kuba', 'Ezdraft']]);
  eq('learned: in its own key', [...mem.keys()], [LEARNED_KEY]);
  eq('learned: forgotten', withoutLearned(list, 'KUBA'), ['Ezdraft']);
  mem.set(LEARNED_KEY, '{"broken"');
  eq('learned: damaged storage = none (never throws)', loadLearned(st), []);
  mem.set(LEARNED_KEY, JSON.stringify(['ok', 5, '', 'x'.repeat(100), 'ok']));
  eq('learned: only sane words, once', loadLearned(st), ['ok']);
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); } };
  eq('learned: a refused save is reported (false), never throws', saveLearned(full, ['a']), false);
  eq('learned: no storage', [loadLearned(null), saveLearned(null, ['a'])], [[], false]);
  const many = Array.from({ length: LEARNED_MAX + 5 }, (_, i) => `w${'x'.repeat(3)}${i}`);
  saveLearned(st, many);
  eq('learned: at most LEARNED_MAX kept (the newest)', [loadLearned(st).length, loadLearned(st).at(-1)], [LEARNED_MAX, many.at(-1)]);
  // A longer list written by someone else (another tab, a hand edit) is cut on reading too.
  mem.set(LEARNED_KEY, JSON.stringify(many));
  eq('learned: an over-long stored list is cut to the newest LEARNED_MAX on load', [loadLearned(st).length, loadLearned(st)[0]], [LEARNED_MAX, many[5]]);
}

// ---------------------------------------------------------------- the script's language (existing metadata)
{
  const p = newProject();
  eq('lang: absent = Czech', scriptLang(p), 'cs');
  eq('lang: set, stored as meta.lang', [setScriptLang(p, 'en'), scriptLang(p), (p.meta as unknown as { lang: string }).lang], [true, 'en', 'en']);
  eq('lang: setting the same again is no change', setScriptLang(p, 'en'), false);
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('lang: kept by normalizeProject (saved and opened again – no format change)', scriptLang(back), 'en');
  eq('lang: the title page fields untouched', back.meta.title, p.meta.title);
  const odd = normalizeProject(JSON.parse(JSON.stringify({ ...p, meta: { ...p.meta, lang: 'xx' } })));
  eq('lang: an unknown value = Czech', scriptLang(odd), 'cs');
  eq('lang: the offered languages include cs and en', ['cs', 'en'].every((id) => SCRIPT_LANGS.some((l) => l.id === id)), true);
}

// ---------------------------------------------------------------- the binary and its recorded hash
{
  const wasm = read('src', 'spell', 'spellbook.wasm');
  const recorded = read('src', 'spell', 'spellbook.wasm.sha256').toString('utf8').split(/\s+/)[0];
  eq('spellbook.wasm: its SHA-256 is the recorded one (npm run build:spell -- --verify rebuilds it)', createHash('sha256').update(wasm).digest('hex'), recorded);
  const mod = await WebAssembly.compile(wasm);
  eq('spellbook.wasm: imports nothing (no access to anything outside its memory)', WebAssembly.Module.imports(mod), []);
  eq('spellbook.wasm: exports the checker API', WebAssembly.Module.exports(mod).map((e) => e.name).filter((n) => n !== 'memory').sort(), ['alloc', 'check', 'dealloc', 'init', 'out_ptr', 'suggest']);
  const dicts = read('src', 'spell', 'dicts.ts').toString('utf8');
  const lock = read('spell-wasm', 'Cargo.lock').toString('utf8');
  const crates = [...lock.matchAll(/name = "([^"]+)"\r?\nversion = "([^"]+)"/g)].filter((m) => m[1] !== 'spell-wasm').map((m) => `${m[1]} ${m[2]}`);
  eq('licences: every crate inside spellbook.wasm and both dictionaries are named in the notices (dicts.ts)', [crates.length > 0, crates.every((c) => dicts.includes(c)), /GNU GPL 2\.0/.test(dicts), /dictionaries\/en/.test(dicts)], [true, true, true, true]);
  eq('dictionaries: emitted as separate files (?url&no-inline), never inlined into the bundle', [...dicts.matchAll(/from '([^']+)'/g)].map((m) => m[1]).filter((s) => /\.(aff|dic|wasm)|license/.test(s)).every((s) => s.endsWith('?url&no-inline')), true);
  // Licence texts: only lazy chunks (a dynamic import), never a static import that would put them in the bundle.
  eq('dictionary licences: loaded on demand (dynamic import), one per dictionary', [[...dicts.matchAll(/import\('([^']+license\?raw)'\)/g)].length, /from '[^']*license/.test(dicts)], [2, false]);
}

// ---------------------------------------------------------------- the real checker
{
  const wasm = read('src', 'spell', 'spellbook.wasm');
  const dict = (l: string) => [read('node_modules', `dictionary-${l}`, 'index.aff').toString('utf8'), read('node_modules', `dictionary-${l}`, 'index.dic').toString('utf8')];
  let t = performance.now();
  const [ea, ed] = dict('en');
  const en = await SpellCore.create(wasm, ea, ed);
  const enMs = performance.now() - t;
  eq('en: correct and misspelled words', ['the', 'houses', 'recieve', 'screenplay', 'teh', "don't"].map((w) => en.check(w)), [true, true, false, true, false, true]);
  eq('en: suggestions', en.suggest('recieve').includes('receive'), true);
  t = performance.now();
  const [ca, cd] = dict('cs');
  const cs = await SpellCore.create(wasm, ca, cd);
  const csMs = performance.now() - t;
  eq('cs: correct (declined, all caps) and misspelled words', ['kůň', 'koňmi', 'nejkrásnějšího', 'KOŇMI', 'Praze', 'prijdu', 'jestě'].map((w) => cs.check(w)), [true, true, true, true, true, false, false]);
  eq('cs: suggestions', cs.suggest('prijdu').includes('přijdu'), true);
  eq('cs: an empty or odd word never breaks the checker', [typeof cs.check(''), cs.check('x'.repeat(200)), Array.isArray(cs.suggest('')), cs.check('kůň')], ['boolean', false, true, true]);
  console.log(`     (load: en ${Math.round(enMs)} ms, cs ${Math.round(csMs)} ms)`);
  eq('answer: a check / suggest request', [answer(cs, { type: 'check', id: 1, words: ['kůň', 'prijdu'] }), answer(cs, { type: 'suggest', id: 2, word: 'prijdu' }).type], [{ type: 'checked', id: 1, wrong: ['prijdu'] }, 'suggested']);
  const trap = { check: () => { throw new Error('unreachable'); }, suggest: () => { throw new Error('unreachable'); } };
  eq('answer: a trap of the module is a failed answer (never no answer)', [answer(trap, { type: 'check', id: 3, words: ['x'] }).type, answer(trap, { type: 'suggest', id: 4, word: 'x' }).type], ['failed', 'failed']);
  const bad = await SpellCore.create(wasm, '', '').then(
    () => 'loaded',
    (e: Error) => e.message,
  );
  eq('an unusable dictionary is refused, not half loaded', typeof bad === 'string', true);
}

// ---------------------------------------------------------------- only the app's own files
eq('ownUrl: the app\'s files (relative, same host) – web and the Tauri scheme', [ownUrl('/assets/cs.dic', 'http://localhost:5175/assets/w.js'), ownUrl('x.dic', 'tauri://localhost/assets/w.js')], ['http://localhost:5175/assets/cs.dic', 'tauri://localhost/assets/x.dic']);
const refused = (u: string, b: string) => { try { ownUrl(u, b); return false; } catch { return true; } };
eq('ownUrl: another host, scheme or port is refused', [refused('https://evil.example/cs.dic', 'http://localhost:5175/w.js'), refused('http://localhost:9999/cs.dic', 'http://localhost:5175/w.js'), refused('https://localhost:5175/cs.dic', 'http://localhost:5175/w.js'), refused('foo://localhost/x', 'tauri://localhost/w.js')], [true, true, true, true]);

// ---------------------------------------------------------------- the worker client (a fake worker)
{
  const sent: SpellRequest[] = [];
  let listener: ((e: MessageEvent<SpellResponse>) => void) | null = null;
  let spawned = 0;
  const reply = (r: SpellResponse) => listener?.({ data: r } as MessageEvent<SpellResponse>);
  const fake: WorkerLike = {
    postMessage: (m) => {
      sent.push(m);
      queueMicrotask(() => {
        if (m.type === 'init') reply({ type: 'ready', ms: 5 });
        else if (m.type === 'check') reply({ type: 'checked', id: m.id, wrong: m.words.filter((w) => w.startsWith('x')) });
        else reply({ type: 'suggested', id: m.id, words: ['návrh'] });
      });
    },
    addEventListener: ((type: string, f: (e: MessageEvent<SpellResponse>) => void) => {
      if (type === 'message') listener = f;
    }) as WorkerLike['addEventListener'],
    terminate: () => undefined,
  };
  let states = 0;
  const c = new SpellClient({ wasm: 'w', aff: 'a', dic: 'd' }, () => (spawned++, fake), () => states++);
  eq('client: nothing started before the first request (start-up untouched)', [spawned, c.state], [0, 'idle']);
  await c.check(['dobře', 'xchyba', 'dobře']);
  eq('client: started on the first check, verdicts kept', [spawned, c.state, c.verdict('dobře'), c.verdict('xchyba'), c.verdict('jiné')], [1, 'ready', true, false, undefined]);
  const before = sent.length;
  eq('client: a known word is not asked again', [await c.check(['dobře', 'xchyba']), sent.length], [false, before]);
  eq('client: suggestions (asked once per word)', [await c.suggest('xchyba'), await c.suggest('xchyba'), sent.filter((m) => m.type === 'suggest').length], [['návrh'], ['návrh'], 1]);
  eq('client: the init asks only the given files', sent[0], { type: 'init', wasm: 'w', aff: 'a', dic: 'd' });
  const many = Array.from({ length: 1000 }, (_, i) => `slovo${i}`);
  await c.check(many);
  eq('client: big lists go in batches (a suggestion never waits long)', sent.filter((m) => m.type === 'check').length >= 3, true);
  // A worker that fails: the state says so, requests answer at once.
  let failL: ((e: MessageEvent<SpellResponse>) => void) | null = null;
  const failing: WorkerLike = {
    postMessage: (m) => queueMicrotask(() => m.type === 'init' && failL?.({ data: { type: 'failed', message: 'Nelze' } } as MessageEvent<SpellResponse>)),
    addEventListener: ((type: string, f: (e: MessageEvent<SpellResponse>) => void) => {
      if (type === 'message') failL = f;
    }) as WorkerLike['addEventListener'],
    terminate: () => undefined,
  };
  const f = new SpellClient({ wasm: 'w', aff: 'a', dic: 'd' }, () => failing);
  await f.check(['něco']);
  await new Promise((r) => setTimeout(r, 0));
  eq('client: a failed worker = state failed with the reason, no verdicts', [f.state, f.error, f.verdict('něco')], ['failed', 'Nelze', undefined]);
  const off = new SpellClient({ wasm: 'w', aff: 'a', dic: 'd' }, () => {
    let l: ((e: MessageEvent<SpellResponse>) => void) | null = null;
    return {
      postMessage: () => queueMicrotask(() => l?.({ data: { type: 'failed', message: 'Failed to fetch' } } as MessageEvent<SpellResponse>)),
      addEventListener: ((type: string, g: (e: MessageEvent<SpellResponse>) => void) => {
        if (type === 'message') l = g;
      }) as WorkerLike['addEventListener'],
      terminate: () => undefined,
    };
  });
  await off.check(['něco']);
  await new Promise((r) => setTimeout(r, 0));
  eq('client: #645 no connection – the reason in Czech', off.error, 'Nepodařilo se spojit se serverem. Zkontrolujte připojení k internetu a zkuste to znovu.');
  eq('client: after failing, requests answer at once', await f.suggest('něco'), []);
  eq('client: after failing, a check asks nothing and says so', [await f.check(['jiné']), f.busy], [false, false]);
  const w = new SpellClient({ wasm: 'w', aff: 'a', dic: 'd' }, () => (spawned++, fake));
  const was = spawned;
  w.warm();
  eq('client: warm() starts the worker (the panel opened) without a request', [spawned - was, w.state], [1, 'loading']);
  eq('client: state changes reported', states >= 2, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
