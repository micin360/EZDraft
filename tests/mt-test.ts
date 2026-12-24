// Machine translation (#360, D-196) with a fake service only (never a real key or call): the languages as the
// services name them, which paragraphs of a scene are sent, the calls' limits, all or nothing, putting the
// answers back by the paragraph's id (a paragraph changed or translated meanwhile), the consent per project on
// the device, the errors' texts (never the service's text) and the shared fixed limits with the Rust command.
import { readFileSync } from 'node:fs';
import {
  applyMt,
  asMtError,
  hasConsent,
  MT_CALL_CHARS,
  MT_CALL_TEXTS,
  MT_CONSENT_KEY,
  mtCalls,
  mtErrorText,
  mtLang,
  mtProvider,
  mtText,
  MtError,
  sceneWork,
  sentState,
  moveConsent,
  setConsent,
  setMtProvider,
  translateItems,
  type MtCall,
  type MtErrorCode,
  type MtItem,
} from '../src/mt';
import { fingerprint, setTranslation, stateOf, trMap } from '../src/translation';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const blk = (p: Project, id: string) => p.blocks.find((b) => b.id === id)!;

function project(): Project {
  return newProject([
    B('s1', 'scene', 'INT. KUCHYNĚ - DEN'),
    B('a1', 'action', 'Petr vaří.'),
    B('n1', 'note', 'pracovní poznámka'),
    B('c1', 'character', 'PETR'),
    B('d1', 'dialogue', 'Dobré ráno.'),
    B('e1', 'action', ''),
    B('s2', 'scene', 'EXT. LES - NOC'),
    B('a2', 'action', 'Tma.'),
  ]);
}
const scene1 = { start: 0, end: 6 };

/** A fake service: answers „[target] text“, remembers what it was sent. */
function fake(): { call: MtCall; sent: { provider: string; source: string; target: string; texts: string[] }[] } {
  const sent: { provider: string; source: string; target: string; texts: string[] }[] = [];
  return {
    sent,
    call: (provider, source, target, texts) => {
      sent.push({ provider, source, target, texts });
      return Promise.resolve(texts.map((t) => `[${target}] ${t}`));
    },
  };
}

class Mem {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

(async () => {
  // ---- languages as the services name them
  eq('DeepL: targets with their variant, sources by language', [mtLang('deepl', 'en', 'target'), mtLang('deepl', 'en-GB', 'target'), mtLang('deepl', 'pt-BR', 'target'), mtLang('deepl', 'zh', 'target'), mtLang('deepl', 'de', 'target'), mtLang('deepl', 'en-GB', 'source'), mtLang('deepl', 'cs', 'source')], ['EN-US', 'EN-GB', 'PT-BR', 'ZH-HANS', 'DE', 'EN', 'CS']);
  eq('Google: its names', [mtLang('google', 'zh', 'target'), mtLang('google', 'nb', 'target'), mtLang('google', 'pt-BR', 'target'), mtLang('google', 'de', 'source')], ['zh-CN', 'no', 'pt', 'de']);
  eq('not a language: none', [mtLang('deepl', 'EN', 'target'), mtLang('google', 'de"x', 'target'), mtLang('google', '', 'source')], [null, null, null]);

  // ---- what a scene sends
  {
    const p = project();
    const w = sceneWork(p, scene1, 'en', false);
    eq('the scene’s paragraphs with text, without notes and empty ones, in order', w.items.map((x) => x.id), ['s1', 'a1', 'c1', 'd1']);
    eq('characters counted', w.chars, 'INT. KUCHYNĚ - DEN'.length + 'Petr vaří.'.length + 4 + 'Dobré ráno.'.length);
    setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks.');
    setTranslation(p, 'en', blk(p, 'd1'), 'Good morning.');
    blk(p, 'd1').text = 'Dobré ráno, Jano.';
    const todo = sceneWork(p, scene1, 'en', false);
    eq('translated ones kept, a changed original sent again', [todo.items.map((x) => x.id), todo.done], [['s1', 'c1', 'd1'], 1]);
    eq('„přepsat i hotové“: all', sceneWork(p, scene1, 'en', true).items.map((x) => x.id), ['s1', 'a1', 'c1', 'd1']);
    const om = project();
    blk(om, 's2').text = 'OMITTED';
    eq('an omitted scene’s heading never', sceneWork(om, { start: 6, end: 8 }, 'en', false).items.map((x) => x.id), ['a2']);
    const edge = project();
    blk(edge, 'a1').text = 'x'.repeat(MT_CALL_CHARS);
    eq('a paragraph of exactly 30 000 characters: sent', sceneWork(edge, scene1, 'en', false).items.some((x) => x.id === 'a1'), true);
    const ctl = project();
    blk(ctl, 'a1').text = '\u0085';
    eq('a paragraph of control characters only: never sent', sceneWork(ctl, scene1, 'en', false).items.some((x) => x.id === 'a1'), false);
    const long = project();
    blk(long, 'a1').text = 'x'.repeat(MT_CALL_CHARS + 1);
    const lw = sceneWork(long, scene1, 'en', false);
    eq('a paragraph too long for one call: left for a manual translation', [lw.items.map((x) => x.id), lw.tooLong], [['s1', 'c1', 'd1'], 1]);
    eq('control characters the service refuses: spaces (line breaks and tabs kept)', mtText('a\u0000b\rc\nd\te\u0085f'), 'a b c\nd\te f');
  }

  // ---- calls: at most 50 texts and 30 000 characters, in order
  {
    const items = (n: number, len: number): MtItem[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, text: 'y'.repeat(len) }));
    eq('50 texts per call', mtCalls(items(120, 1)).map((c) => c.length), [MT_CALL_TEXTS, MT_CALL_TEXTS, 20]);
    eq('30 000 characters per call', mtCalls(items(4, 10_000)).map((c) => c.length), [3, 1]);
    eq('order kept', mtCalls(items(60, 1)).flat().map((x) => x.id), items(60, 1).map((x) => x.id));
    eq('nothing: no call', mtCalls([]), []);
    // The same limits as the Rust command (src-tauri/src/mt.rs).
    const rs = readFileSync('src-tauri/src/mt.rs', 'utf8');
    eq('limits shared with the app’s command', [rs.includes(`MAX_TEXTS: usize = ${MT_CALL_TEXTS};`), rs.includes(`MAX_CHARS: usize = ${MT_CALL_CHARS.toLocaleString('en').replace(/,/g, '_')};`)], [true, true]);
    eq('the command’s addresses are fixed HTTPS ones', ['https://api-free.deepl.com/v2/translate', 'https://api.deepl.com/v2/translate', 'https://translation.googleapis.com/language/translate/v2'].every((u) => rs.includes(`"${u}"`)), true);
  }

  // ---- translating: call after call, languages as the service names them, all or nothing
  {
    const f = fake();
    const items: MtItem[] = Array.from({ length: 60 }, (_, i) => ({ id: `b${i}`, text: `t${i}` }));
    const steps: string[] = [];
    const got = await translateItems(items, 'deepl', 'cs', 'en', f.call, (i, n) => steps.push(`${i}/${n}`));
    eq('two calls, the service’s languages', f.sent.map((s) => [s.provider, s.source, s.target, s.texts.length]), [['deepl', 'CS', 'EN-US', 50], ['deepl', 'CS', 'EN-US', 10]]);
    eq('answers by the paragraph’s id', [got.get('b0'), got.get('b59'), got.size], ['[EN-US] t0', '[EN-US] t59', 60]);
    eq('progress', steps, ['0/2', '1/2']);
    let calls = 0;
    const failing: MtCall = () => (++calls === 2 ? Promise.reject('quota') : Promise.resolve(Array(50).fill('x')));
    const err = await translateItems(items, 'google', 'cs', 'de', failing).then(() => null, (e: unknown) => e);
    eq('an error in a later call: rejected with its code, nothing returned', [err instanceof MtError, (err as MtError).code], [true, 'quota']);
    const wrong: MtCall = (_p, _s, _t, texts) => Promise.resolve(texts.slice(1));
    eq('another count of answers: service', await translateItems(items.slice(0, 3), 'deepl', 'cs', 'de', wrong).then(() => '', (e: MtError) => e.code), 'service');
    const notText: MtCall = (_p, _s, _t, texts) => Promise.resolve(texts.map(() => 1 as unknown as string));
    eq('an answer that is not text: service', await translateItems(items.slice(0, 2), 'deepl', 'cs', 'de', notText).then(() => '', (e: MtError) => e.code), 'service');
    const none = fake();
    eq('a language that is none: refused, nothing sent', [await translateItems(items, 'deepl', 'cs', 'EN', none.call).then(() => '', (e: MtError) => e.code), none.sent.length], ['refused', 0]);
    eq('an unknown error of the command: service (its text never shown)', [asMtError('Some text with SECRET').code, asMtError(new Error('x')).code, asMtError('bad-key').code], ['service', 'service', 'bad-key']);
  }

  // ---- putting the answers back
  {
    const p = project();
    const work = sceneWork(p, scene1, 'en', false).items;
    const res = new Map(work.map((x) => [x.id, `EN ${x.text}`]));
    eq('every paragraph translated', [applyMt(p, 'en', work, res, false), trMap(p, 'en').get('d1')?.text], [4, 'EN Dobré ráno.']);
    eq('marked with the original sent (current)', stateOf(blk(p, 'd1'), trMap(p, 'en').get('d1')), 'done');
    // Meanwhile: a paragraph deleted, one changed, one translated by hand.
    const q = project();
    const w2 = sceneWork(q, scene1, 'en', false).items;
    q.blocks = q.blocks.filter((b) => b.id !== 'c1');
    blk(q, 'd1').text = 'Dobré ráno, Jano.';
    setTranslation(q, 'en', blk(q, 'a1'), 'Peter cooks (by hand).');
    const r2 = new Map(w2.map((x) => [x.id, `EN ${x.text}`]));
    eq('meanwhile: deleted skipped, translated by hand kept', [applyMt(q, 'en', w2, r2, false), trMap(q, 'en').has('c1'), trMap(q, 'en').get('a1')?.text], [2, false, 'Peter cooks (by hand).']);
    eq('a paragraph changed meanwhile: translated, marked „Originál se změnil“', [trMap(q, 'en').get('d1')?.h === fingerprint('Dobré ráno.'), stateOf(blk(q, 'd1'), trMap(q, 'en').get('d1'))], [true, 'stale']);
    eq('„přepsat i hotové“ overwrites', [applyMt(q, 'en', w2, r2, true), trMap(q, 'en').get('a1')?.text], [1, 'EN Petr vaří.']);
    eq('an empty answer changes nothing', applyMt(q, 'en', [{ id: 'a2', text: 'Tma.' }], new Map([['a2', '  ']]), false), 0);
    const full = project();
    full.translations = Array.from({ length: 100_000 }, (_, i) => ({ id: `en:x${i}`, b: `x${i}`, l: 'en', text: 'a' }));
    eq('the project’s translations full: said, nothing cut', applyMt(full, 'en', [{ id: 'a1', text: 'Petr vaří.' }], new Map([['a1', 'Petr cooks.']]), false), 'full');
    // Full halfway: the first (an edit of a record) fits, the second (a new one) does not – nothing kept.
    const half = project();
    half.translations = Array.from({ length: 99_999 }, (_, i) => ({ id: `en:x${i}`, b: `x${i}`, l: 'en', text: 'a' }));
    setTranslation(half, 'en', blk(half, 'a1'), 'Old.');
    eq('full halfway: all or nothing', [applyMt(half, 'en', [{ id: 'a1', text: 'Petr vaří.' }, { id: 'd1', text: 'Dobré ráno.' }], new Map([['a1', 'New.'], ['d1', 'Morning.']]), true), trMap(half, 'en').get('a1')?.text, half.translations.length], ['full', 'Old.', 100_000]);
    // „Přepsat i hotové“ with what was sent: a translation changed while waiting is kept.
    const ow = project();
    setTranslation(ow, 'en', blk(ow, 'a1'), 'Before.');
    const its = sceneWork(ow, scene1, 'en', true).items;
    const sent = sentState(ow, 'en', its);
    setTranslation(ow, 'en', blk(ow, 'a1'), 'Changed while waiting.');
    const r3 = new Map(its.map((x) => [x.id, `EN ${x.text}`]));
    eq('overwrite keeps a translation changed while waiting', [applyMt(ow, 'en', its, r3, true, sent), trMap(ow, 'en').get('a1')?.text, trMap(ow, 'en').get('d1')?.text], [3, 'Changed while waiting.', 'EN Dobré ráno.']);
    const kept = project();
    setTranslation(kept, 'en', blk(kept, 'a1'), 'Done.');
    eq('an empty answer never clears a translation (also overwriting)', [applyMt(kept, 'en', [{ id: 'a1', text: 'Petr vaří.' }], new Map([['a1', ' ']]), true), trMap(kept, 'en').get('a1')?.text], [0, 'Done.']);
    const cr = project();
    blk(cr, 'a1').text = 'Petr\u000bvaří.';
    const crw = sceneWork(cr, scene1, 'en', false).items;
    applyMt(cr, 'en', crw, new Map(crw.map((x) => [x.id, 'T'])), false);
    eq('the fingerprint of the original (not of the text sent): current', [crw.find((x) => x.id === 'a1')?.text, stateOf(blk(cr, 'a1'), trMap(cr, 'en').get('a1'))], ['Petr vaří.', 'done']);
  }

  // ---- the device's choices: the service, the consent per project and service (never in the project)
  {
    const s = new Mem();
    eq('DeepL by default', mtProvider(s), 'deepl');
    setMtProvider('google', s);
    eq('the chosen service', mtProvider(s), 'google');
    s.setItem('aidraft.mt.provider', 'evil');
    eq('an unknown value: DeepL', mtProvider(s), 'deepl');
    eq('no consent at first', hasConsent('p1', 'deepl', s), false);
    setConsent('p1', 'deepl', true, s);
    eq('consent per project and service', [hasConsent('p1', 'deepl', s), hasConsent('p1', 'google', s), hasConsent('p2', 'deepl', s)], [true, false, false]);
    setConsent(null, 'deepl', true, s);
    eq('a project without a key (never saved): never remembered', hasConsent(null, 'deepl', s), false);
    moveConsent('p1', 'p2', s);
    eq('renamed (#591): the consent goes along, none left at the old place', [hasConsent('p1', 'deepl', s), hasConsent('p2', 'deepl', s), hasConsent('p2', 'google', s)], [false, true, false]);
    moveConsent('p2', 'p1', s);
    setConsent('p3', 'google', true, s);
    moveConsent('p3', null, s);
    eq('renamed, its new place not known: asked anew', hasConsent('p3', 'google', s), false);
    setConsent('p1', 'deepl', false, s);
    eq('withdrawn', hasConsent('p1', 'deepl', s), false);
    s.setItem(MT_CONSENT_KEY, '{bad');
    eq('a broken value: no consent', hasConsent('p1', 'deepl', s), false);
    const p = project();
    setConsent('p1', 'deepl', true, s);
    eq('nothing of the machine translation in the project', JSON.stringify(p).includes('mt'), false);
  }

  // ---- errors: Czech, what to do, never the service's text
  {
    const codes: MtErrorCode[] = ['refused', 'no-key', 'bad-key', 'quota', 'rejected', 'service', 'offline', 'timeout', 'too-big', 'unsupported', 'busy'];
    const texts = codes.flatMap((c) => [mtErrorText(c, 'deepl'), mtErrorText(c, 'google')]);
    eq('every error has its text', texts.every((t) => t.length > 10), true);
    eq('Google’s refused key names its daily limit too', mtErrorText('bad-key', 'google').includes('limit'), true);
  }

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
