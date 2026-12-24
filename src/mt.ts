/**
 * Machine translation of a scene (#360, D-196) – the logic without the page: which paragraphs of a scene go to
 * the service, how they are split into calls, the languages as the service names them, putting the answers
 * back (by the paragraph's id, as one step of Zpět), the consent per project on this device and the texts of
 * the errors. The call itself is the app's command `mt_translate` (src-tauri/src/mt.rs): the key stays in the
 * system keychain (`secrets.ts`, name `translate`) and never comes to the page. Desktop only – the web has no
 * way to call the services without a server (CORS) and keeps no key.
 *
 * Nothing is sent without the user's click and a dialog that names the service, the scene, the number of
 * paragraphs and characters; the first time in a project (per service) the dialog asks for consent, kept on
 * this device only (never in the project – a collaborator consents for themselves).
 */
import { isLangTag, type Block, type Project } from './types';
import { wellFormed } from './shorttext';
import { setTranslation, stateOf, trMap, translatable } from './translation';

export type MtProvider = 'deepl' | 'google';

export const MT_PROVIDERS: readonly { id: MtProvider; label: string; keyHelp: string }[] = [
  { id: 'deepl', label: 'DeepL', keyHelp: 'Klíč najdete v účtu DeepL (API Free nebo Pro) v části API Keys. Bezplatný účet má měsíčně 500 000 znaků.' },
  { id: 'google', label: 'Google Cloud Translation', keyHelp: 'Klíč vytvoříte v Google Cloud Console (API klíč s povoleným Cloud Translation API); Google po vyčerpání bezplatných znaků účtuje podle vašeho fakturačního účtu.' },
];
export const mtLabel = (p: MtProvider): string => MT_PROVIDERS.find((x) => x.id === p)?.label ?? p;
export const isMtProvider = (v: unknown): v is MtProvider => v === 'deepl' || v === 'google';

/** Device keys (localStorage): the chosen service, the projects that consented (never the key – keychain only). */
export const MT_PROVIDER_KEY = 'aidraft.mt.provider';
export const MT_CONSENT_KEY = 'aidraft.mt.consent';

/** One call (src-tauri/src/mt.rs checks the same): at most 50 texts and 30 000 characters. */
export const MT_CALL_TEXTS = 50;
export const MT_CALL_CHARS = 30_000;

// ------------------------------------------------------------------ languages

const DEEPL_TARGET: Record<string, string> = { en: 'EN-US', 'en-GB': 'EN-GB', pt: 'PT-PT', 'pt-BR': 'PT-BR', zh: 'ZH-HANS' };
const GOOGLE_LANG: Record<string, string> = { zh: 'zh-CN', nb: 'no', 'en-GB': 'en', pt: 'pt-PT', 'pt-BR': 'pt' };

/**
 * A language tag (BCP 47, as the project keeps it) as the service names it: DeepL `EN-US`, `PT-BR`, `ZH-HANS`
 * (a source only by its language, `EN`); Google `de`, `zh-CN`. Null = not a language.
 */
export function mtLang(provider: MtProvider, tag: string, role: 'source' | 'target'): string | null {
  if (!isLangTag(tag)) return null;
  const base = tag.split('-')[0];
  if (provider === 'deepl') return role === 'source' ? base.toUpperCase() : (DEEPL_TARGET[tag] ?? tag.toUpperCase());
  return GOOGLE_LANG[tag] ?? tag;
}

// ------------------------------------------------------------------ what is sent

/** A paragraph sent: its id and the original's text as sent (its fingerprint marks the translation). */
export interface MtItem {
  id: string;
  /** The text sent (characters the service refuses as spaces). */
  text: string;
  /** The original as the script has it (its fingerprint marks the translation); absent = `text`. */
  orig?: string;
}

/** Characters the service would refuse (control characters but line breaks and tabs) as spaces. */
export const mtText = (s: string): string => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ');

const chars = (s: string) => [...s].length;

export interface SceneWork {
  /** The paragraphs to send. */
  items: MtItem[];
  /** Translated paragraphs kept (sent only with „přepsat i hotové“). */
  done: number;
  /** Paragraphs too long for one call (left for a manual translation). */
  tooLong: number;
  chars: number;
}

/**
 * The paragraphs of the blocks [start, end) to send: those to translate (without a translation or with a
 * changed original); with `overwrite` also the translated ones. Notes, empty paragraphs and an omitted
 * scene's heading never.
 */
export function sceneWork(p: Pick<Project, 'blocks' | 'translations'>, range: { start: number; end: number }, lang: string, overwrite: boolean): SceneWork {
  const map = trMap(p, lang);
  const out: SceneWork = { items: [], done: 0, tooLong: 0, chars: 0 };
  for (const b of p.blocks.slice(range.start, range.end)) {
    if (!translatable(b) || !mtText(b.text).trim()) continue;
    if (stateOf(b, map.get(b.id)) === 'done') {
      out.done++;
      if (!overwrite) continue;
    }
    const text = mtText(b.text);
    const n = chars(text);
    if (n > MT_CALL_CHARS) {
      out.tooLong++;
      continue;
    }
    out.items.push({ id: b.id, text, orig: b.text });
    out.chars += n;
  }
  return out;
}

/** The items in calls of at most 50 texts and 30 000 characters, in the script's order. */
export function mtCalls(items: readonly MtItem[]): MtItem[][] {
  const out: MtItem[][] = [];
  let cur: MtItem[] = [];
  let n = 0;
  for (const it of items) {
    const c = chars(it.text);
    if (cur.length && (cur.length >= MT_CALL_TEXTS || n + c > MT_CALL_CHARS)) {
      out.push(cur);
      cur = [];
      n = 0;
    }
    cur.push(it);
    n += c;
  }
  if (cur.length) out.push(cur);
  return out;
}

// ------------------------------------------------------------------ the call

export type MtErrorCode = 'refused' | 'no-key' | 'bad-key' | 'quota' | 'rejected' | 'service' | 'offline' | 'timeout' | 'too-big' | 'unsupported' | 'busy';
const CODES: readonly MtErrorCode[] = ['refused', 'no-key', 'bad-key', 'quota', 'rejected', 'service', 'offline', 'timeout', 'too-big', 'unsupported', 'busy'];

/** An error of the service as a code (its text is never shown – it could repeat the texts or the key). */
export class MtError extends Error {
  constructor(readonly code: MtErrorCode) {
    super(code);
    this.name = 'MtError';
  }
}
export const asMtError = (e: unknown): MtError => (e instanceof MtError ? e : new MtError(CODES.includes(e as MtErrorCode) ? (e as MtErrorCode) : 'service'));

/** The Czech text of an error (what to do). */
export function mtErrorText(code: MtErrorCode, provider: MtProvider): string {
  const s = mtLabel(provider);
  switch (code) {
    case 'no-key':
      return `Klíč pro ${s} není v tomto zařízení uložený – zadejte ho v Překlad › ⋯ › Strojový překlad – služba a klíč.`;
    case 'bad-key':
      return provider === 'google'
        ? `${s} klíč odmítl nebo je vyčerpaný denní limit – zkontrolujte klíč (patří ke zvolené službě?) a limity v Google Cloud Console.`
        : `${s} klíč odmítl – zkontrolujte, že patří ke zvolené službě (Překlad › ⋯ › Strojový překlad – služba a klíč).`;
    case 'quota':
      return `${s}: vyčerpaný limit znaků nebo příliš mnoho požadavků – zkuste to později nebo zkontrolujte účet u služby.`;
    case 'rejected':
      return `${s} tento požadavek nepřijal – nejspíš nepodporuje jazyk originálu nebo překladu.`;
    case 'offline':
      return `${s} není dostupný – zkontrolujte připojení k internetu.`;
    case 'timeout':
      return `${s} neodpověděl včas – zkuste to znovu, případně s kratší scénou.`;
    case 'too-big':
      return `Odpověď služby ${s} je příliš velká.`;
    case 'unsupported':
      return 'Strojový překlad je v aplikaci pro Windows.';
    case 'busy':
      return 'Strojový překlad už běží – počkejte, až doběhne.';
    case 'refused':
      return 'Tento text nebo jazyk nejde poslat k překladu.';
    default:
      return `${s} teď nepřeložil – zkuste to znovu později.`;
  }
}

/** Sends one call: `mt_translate` of the app (tests give their own). Answers the texts in the order sent. */
export type MtCall = (provider: MtProvider, source: string, target: string, texts: string[]) => Promise<string[]>;

/** The app's command (desktop). */
export const appCall: MtCall = async (provider, source, target, texts) => {
  const core = await import('@tauri-apps/api/core');
  try {
    // (The app's commands refuse a text with half of an emoji alone – #614.)
    return await core.invoke<string[]>('mt_translate', { provider, source, target, texts: texts.map(wellFormed) });
  } catch (e) {
    throw asMtError(e);
  }
};

/**
 * Translates the items, call after call (`progress` after each); all or nothing – an error rejects (MtError)
 * and nothing is put back. A wrong answer (another count, not text) = 'service'.
 */
export async function translateItems(items: readonly MtItem[], provider: MtProvider, source: string, target: string, call: MtCall, progress?: (done: number, of: number) => void): Promise<Map<string, string>> {
  const src = mtLang(provider, source, 'source');
  const tgt = mtLang(provider, target, 'target');
  if (!src || !tgt) throw new MtError('refused');
  const calls = mtCalls(items);
  const out = new Map<string, string>();
  for (let i = 0; i < calls.length; i++) {
    progress?.(i, calls.length);
    let got: unknown;
    try {
      got = await call(provider, src, tgt, calls[i].map((x) => x.text));
    } catch (e) {
      throw asMtError(e);
    }
    if (!Array.isArray(got) || got.length !== calls[i].length || got.some((x) => typeof x !== 'string')) throw new MtError('service');
    calls[i].forEach((it, j) => out.set(it.id, got[j] as string));
  }
  return out;
}

/** The translations of the items as they are when sent (`applyMt` keeps one changed since). */
export function sentState(p: Pick<Project, 'translations'>, lang: string, items: readonly MtItem[]): Map<string, string | undefined> {
  const map = trMap(p, lang);
  return new Map(items.map((x) => [x.id, map.get(x.id)?.text]));
}

/**
 * Puts the answers into the project (the caller makes it one step of Zpět): each by its paragraph's id with
 * the fingerprint of the original sent – a paragraph changed meanwhile shows „Originál se změnil“; a deleted
 * one is skipped; one translated meanwhile is kept (without `overwrite` any translated one; with `sent`, any
 * whose translation changed since it was sent – also with `overwrite`). 'full' = the project's translations
 * are full: nothing is put back (all or nothing).
 */
export function applyMt(p: Project, lang: string, items: readonly MtItem[], results: ReadonlyMap<string, string>, overwrite: boolean, sent?: ReadonlyMap<string, string | undefined>): number | 'full' {
  const blocks = new Map<string, Block>(p.blocks.map((b) => [b.id, b]));
  const saved = p.translations ? p.translations.slice() : null;
  let n = 0;
  for (const it of items) {
    const text = results.get(it.id);
    const b = blocks.get(it.id);
    if (text === undefined || !b || !text.trim()) continue;
    const now = trMap(p, lang).get(it.id);
    if (sent && sent.has(it.id) && sent.get(it.id) !== now?.text) continue;
    if (!overwrite && stateOf(b, now) === 'done') continue;
    const r = setTranslation(p, lang, { id: it.id, text: it.orig ?? it.text }, text);
    if (r === 'full') {
      // (no spread: a full project has 100 000 records – too many arguments for one call)
      if (p.translations) {
        p.translations.length = 0;
        for (const x of saved ?? []) p.translations.push(x);
      }
      return 'full';
    }
    if (r) n++;
  }
  return n;
}

// ------------------------------------------------------------------ the device's choices

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const local = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export function mtProvider(s: Store | null = local()): MtProvider {
  try {
    const v = s?.getItem(MT_PROVIDER_KEY);
    return isMtProvider(v) ? v : 'deepl';
  } catch {
    return 'deepl';
  }
}
export function setMtProvider(p: MtProvider, s: Store | null = local()) {
  try {
    s?.setItem(MT_PROVIDER_KEY, p);
  } catch {
    /* storage blocked: this run only */
  }
}

/** At most this many projects remembered (the oldest consent forgotten first – asked again). */
const CONSENTS_MAX = 500;

function consents(s: Store | null): string[] {
  try {
    const v: unknown = JSON.parse(s?.getItem(MT_CONSENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-CONSENTS_MAX) : [];
  } catch {
    return [];
  }
}
const consentId = (project: string, provider: MtProvider) => `${provider}:${project}`;

/** Whether the user consented, on this device, to sending this project's text to the service. */
export function hasConsent(project: string | null, provider: MtProvider, s: Store | null = local()): boolean {
  return !!project && consents(s).includes(consentId(project, provider));
}
export function setConsent(project: string | null, provider: MtProvider, on: boolean, s: Store | null = local()) {
  if (!project) return;
  const id = consentId(project, provider);
  const list = consents(s).filter((x) => x !== id);
  if (on) list.push(id);
  try {
    s?.setItem(MT_CONSENT_KEY, JSON.stringify(list.slice(-CONSENTS_MAX)));
  } catch {
    /* storage blocked: asked again next time */
  }
}
/** The project moved (renamed): its consent goes with it – a new project at the old place is asked anew (#591); `to` null = where it is now isn't known: asked anew too. */
export function moveConsent(from: string, to: string | null, s: Store | null = local()) {
  if (from === to) return;
  for (const { id } of MT_PROVIDERS) {
    if (!hasConsent(from, id, s)) continue;
    setConsent(from, id, false, s);
    setConsent(to, id, true, s);
  }
}
