/**
 * Final Draft XML (.fdx) import and export (#177, D-122).
 *
 * The file is untrusted input: a small XML reader of our own (no DOMParser, no network or file access)
 * that refuses any DOCTYPE / ENTITY declaration (no DTD, no external or custom entities), knows only the
 * five predefined entities and character references to valid XML characters, skips comments, processing
 * instructions and CDATA markers (CDATA text is kept), and stops at the limits below. Only the screenplay
 * is taken: paragraphs by type, the title page, scene summaries and scene numbers.
 */
import { lockScenes, sceneLabels } from './scenes';
import { ACT_END_RE } from './paginate';
import { clipGraphemes, cleanShortText, stripInvisible } from './shorttext';
import { uid, type Block, type ElementType, type SceneLock, type TitleMeta } from './types';

/** Limits of an imported file. */
export const FDX_LIMITS = { chars: 20 * 1024 * 1024, depth: 64, paragraphs: 200_000, paragraphChars: 200_000, nodes: 1_000_000 };

export class FdxError extends Error {}

export interface ParsedFdx {
  meta: Partial<TitleMeta>;
  blocks: Block[];
  /**
   * Scene numbers locked from the file, else null: only production numbers (every scene has a unique
   * number and they are not just 1, 2, … N in order – letters, gaps or another order).
   */
  sceneLock: SceneLock | null;
  /** Every scene was numbered 1, 2, … N in order: the same numbers come out unlocked, nothing to say. */
  plainNumbers?: boolean;
  /** Scenes with a number in the file (shown when not all had one). */
  numbered: number;
  scenes: number;
  /** Paragraphs of a type EZDraft doesn't know, imported as action. */
  unknown: number;
}

/** A cheap check before the real parse (the extension alone is not enough for renamed files). */
export function looksLikeFdx(name: string, content: string): boolean {
  if (/\.fdx$/i.test(name)) return true;
  const head = content.slice(0, 2000).replace(/^\uFEFF/, '').trimStart();
  return head.startsWith('<') && /<FinalDraft[\s>]/.test(head);
}

// ------------------------------------------------------------------ XML reader

interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: (XNode | string)[];
}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
/** A name at `at` (sticky match, no copies of the source). */
function nameAt(src: string, at: number): string | null {
  NAME.lastIndex = at;
  const m = NAME.exec(src);
  return m ? m[0] : null;
}
/** Characters allowed in XML 1.0 (besides surrogate pairs, which JavaScript strings carry as such). */
const validChar = (c: number) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
/** Own keys only: `constructor`, `__proto__` … of Object.prototype are never a known entity or type. */
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** Attributes on one element (FDX has a handful). */
const MAX_ATTRS = 64;

function decode(s: string): string {
  return s.replace(/&([^;&\s]{1,12});/g, (all, e: string) => {
    if (own(ENTITIES, e)) return ENTITIES[e];
    const m = /^#(x[0-9a-fA-F]{1,6}|[0-9]{1,7})$/.exec(e);
    // Nothing of the file repeated in the message (it may hold direction characters).
    if (!m) throw new FdxError('Soubor obsahuje neznámou entitu (jen &lt; &gt; &amp; &quot; &apos; a číselné odkazy jsou dovolené).');
    const c = m[1][0] === 'x' ? parseInt(m[1].slice(1), 16) : parseInt(m[1], 10);
    return validChar(c) ? String.fromCodePoint(c) : '';
  });
}

/** Parses XML into a tree; throws FdxError on anything unsafe, malformed or over the limits. */
export function parseXml(src: string): XNode {
  if (src.length > FDX_LIMITS.chars) throw new FdxError('Soubor je příliš velký (víc než 20 MB).');
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new FdxError('Soubor obsahuje deklaraci DTD nebo entit – takový soubor z bezpečnostních důvodů neotevřu.');
  const root: XNode = { name: '#root', attrs: {}, children: [] };
  const stack: XNode[] = [root];
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  let nodes = 0;
  const top = () => stack[stack.length - 1];
  const text = (t: string) => {
    if (!t) return;
    // Text counts too (a file of empty instructions between letters would be millions of pieces).
    if (++nodes > FDX_LIMITS.nodes) throw new FdxError('Soubor má příliš mnoho prvků.');
    top().children.push(t);
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      text(decode(src.slice(i)));
      break;
    }
    text(decode(src.slice(i, lt)));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončený komentář).');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončená sekce CDATA).');
      text(src.slice(lt + 9, end));
      i = end + 3;
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončená instrukce).');
      i = end + 2;
    } else if (src.startsWith('<!', lt)) {
      throw new FdxError('Soubor obsahuje nepodporovanou deklaraci XML.');
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt);
      if (end < 0) throw new FdxError('Poškozený soubor (neukončená značka).');
      const name = src.slice(lt + 2, end).trim();
      if (stack.length < 2 || top().name !== name) throw new FdxError('Poškozený soubor (značky do sebe nezapadají).');
      stack.pop();
      i = end + 1;
    } else {
      const tag = nameAt(src, lt + 1);
      if (!tag) throw new FdxError('Poškozený soubor (neplatná značka).');
      const node: XNode = { name: tag, attrs: {}, children: [] };
      let j = lt + 1 + tag.length;
      // Attributes.
      for (;;) {
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '>' || src.startsWith('/>', j)) break;
        const a = nameAt(src, j);
        if (!a) throw new FdxError('Poškozený soubor (neplatný atribut).');
        if (Object.keys(node.attrs).length >= MAX_ATTRS) throw new FdxError('Poškozený soubor (příliš mnoho atributů).');
        j += a.length;
        while (/\s/.test(src[j] ?? '')) j++;
        if (src[j] !== '=') throw new FdxError('Poškozený soubor (atribut bez hodnoty).');
        j++;
        while (/\s/.test(src[j] ?? '')) j++;
        const q = src[j];
        if (q !== '"' && q !== "'") throw new FdxError('Poškozený soubor (hodnota atributu bez uvozovek).');
        const end = src.indexOf(q, j + 1);
        if (end < 0) throw new FdxError('Poškozený soubor (neukončená hodnota atributu).');
        const value = src.slice(j + 1, end);
        if (value.includes('<')) throw new FdxError('Poškozený soubor (znak < v atributu).');
        node.attrs[a] = decode(value);
        j = end + 1;
      }
      if (++nodes > FDX_LIMITS.nodes) throw new FdxError('Soubor má příliš mnoho prvků.');
      top().children.push(node);
      if (src.startsWith('/>', j)) i = j + 2;
      else {
        if (stack.length > FDX_LIMITS.depth) throw new FdxError('Soubor je příliš hluboce vnořený.');
        stack.push(node);
        i = j + 1;
      }
    }
  }
  if (stack.length !== 1) throw new FdxError('Poškozený soubor (neuzavřené značky).');
  return root;
}

const kids = (n: XNode, name: string) => n.children.filter((c): c is XNode => typeof c !== 'string' && c.name === name);
const kid = (n: XNode | undefined, name: string) => (n ? kids(n, name)[0] : undefined);

/** The text of a paragraph: its <Text> runs joined (tabs → spaces, line breaks kept). */
function paraText(p: XNode): string {
  let s = '';
  for (const c of p.children) {
    if (typeof c !== 'string' && c.name === 'Text') for (const t of c.children) if (typeof t === 'string') s += t;
  }
  if (s.length > FDX_LIMITS.paragraphChars) throw new FdxError('Soubor obsahuje příliš dlouhý odstavec.');
  // Control characters out (line breaks stay), the text as the editor keeps it.
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

const TYPE: Record<string, ElementType> = {
  'Scene Heading': 'scene',
  Action: 'action',
  General: 'general',
  Shot: 'shot',
  'Cast List': 'action',
  'New Act': 'act',
  'End of Act': 'act',
  Character: 'character',
  Parenthetical: 'parenthetical',
  Dialogue: 'dialogue',
  Transition: 'transition',
};

/** A parenthetical's text in brackets, as the editor keeps it (#297): „beat“ → „(beat)“; empty stays empty. */
export function inParens(text: string): string {
  const t = text.trim();
  if (!t || (t.startsWith('(') && t.endsWith(')'))) return text;
  return `${t.startsWith('(') ? '' : '('}${t}${t.endsWith(')') ? '' : ')'}`;
}

const SYNOPSIS_MAX = 10_000;
const CONTACT_MAX = 2_000;
/**
 * Lines joined, cut first (never cleaning megabytes), cleaned (D-120), then clipped to `max` characters
 * as the user sees them (never half an emoji).
 */
function clipped(lines: string[], max: number): string {
  let s = '';
  for (const l of lines) {
    s += (s ? '\n' : '') + l;
    if (s.length > max * 4) break;
  }
  return clipGraphemes(stripInvisible(s.slice(0, max * 4)).trim(), max).trim();
}

/** A scene number usable as a locked number ("12", "12A", "A1"). */
const SCENE_NO = /^[0-9A-Z][0-9A-Z.-]{0,9}$/;

const CREDIT_WORDS = String.raw`written\s+by|screenplay\s+by|teleplay\s+by|story\s+by|by|scénář|napsal[a]?|autor`;
const CREDIT = new RegExp(`^(${CREDIT_WORDS})(?=[\\s:]|$)`, 'iu');
/** A whole line that is only a credit ("Written by", "Scénář:") – no title then. */
const CREDIT_ONLY = new RegExp(`^(${CREDIT_WORDS})\\s*:?$`, 'iu');
const SOURCE = /^(based\s+on|adapted\s+from|from\s+the|podle|na\s+motivy|námět)(?=[\s:]|$)/iu;
const DATE = /^(\d{1,4}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{1,4}|(draft|verze|revize)(?=[\s:]).*\d)/iu;

/**
 * Title page paragraphs → title, credit, author, source, date, contact (heuristics, cleaned – D-120).
 * Centered lines: the title, the credit ("Written by", "Scénář" …) and the author after it (without a
 * credit: the author), then the source. Other lines: a date (or the first right-aligned line) is the
 * draft date, the rest is the contact.
 */
function titleMeta(lines: { align: string; text: string }[]): Partial<TitleMeta> {
  const ls = lines.map((l) => ({ align: l.align, text: l.text.trim() })).filter((l) => l.text);
  const center = ls.filter((l) => !l.align || l.align === 'Center').map((l) => l.text);
  const other = ls.filter((l) => l.align && l.align !== 'Center');
  const meta: Partial<TitleMeta> = {};
  let i = 0;
  if (center[i] && !CREDIT_ONLY.test(center[i])) meta.title = center[i++];
  if (center[i] && CREDIT.test(center[i])) meta.credit = center[i++];
  if (center[i] && !SOURCE.test(center[i])) meta.author = center[i++];
  const contact: string[] = [];
  if (center.length > i) meta.source = center.slice(i).join(' ');
  for (const l of other) {
    if (!meta.draftDate && (DATE.test(l.text) || l.align === 'Right')) meta.draftDate = l.text;
    else contact.push(l.text);
  }
  if (contact.length) meta.contact = contact.join('\n');
  const out: Partial<TitleMeta> = {};
  for (const [k, v] of Object.entries(meta) as [keyof TitleMeta, string][]) {
    const clean = k === 'contact' ? clipped([v], CONTACT_MAX) : cleanShortText(v, 300);
    if (clean) out[k] = clean;
  }
  return out;
}

/** Reads an FDX screenplay. Throws FdxError with a message for the user. */
export function parseFdx(src: string): ParsedFdx {
  const root = parseXml(src);
  const fd = kid(root, 'FinalDraft');
  if (!fd) throw new FdxError('Soubor není scénář Final Draft (chybí FinalDraft).');
  const content = kid(fd, 'Content');
  if (!content) throw new FdxError('Soubor Final Draft neobsahuje scénář (chybí Content).');

  const blocks: Block[] = [];
  const numbers: Record<string, string> = {};
  let unknown = 0;
  let scenes = 0;
  let numbered = 0;
  const visit = (p: XNode) => {
    if (blocks.length >= FDX_LIMITS.paragraphs) throw new FdxError('Soubor má příliš mnoho odstavců.');
    // Dual dialogue: its paragraphs one after another.
    const dual = kid(p, 'DualDialogue');
    if (dual) {
      for (const q of kids(dual, 'Paragraph')) visit(q);
      return;
    }
    const typeName = p.attrs.Type ?? 'Action';
    let type = own(TYPE, typeName) ? TYPE[typeName] : undefined;
    if (!type) {
      type = 'action';
      unknown++;
    }
    const text = paraText(p);
    const b: Block = { id: uid(), type, text: type === 'scene' ? text.replace(/\n+/g, ' ') : type === 'parenthetical' ? inParens(text) : text };
    if (type === 'scene') {
      scenes++;
      // Locked numbers are capitals and digits ("12A", "A1" – scenes.ts adds letters after them).
      const no = (p.attrs.Number ?? '').trim().toUpperCase();
      if (no && SCENE_NO.test(no)) {
        numbers[b.id] = no;
        numbered++;
      }
      const sum = kid(kid(p, 'SceneProperties'), 'Summary');
      const summary = sum ? clipped(kids(sum, 'Paragraph').map(paraText), SYNOPSIS_MAX) : '';
      if (summary) b.synopsis = summary;
    }
    blocks.push(b);
  };
  for (const p of kids(content, 'Paragraph')) visit(p);

  const unique = new Set(Object.values(numbers)).size === numbered;
  const all = scenes > 0 && numbered === scenes && unique;
  // Plain 1, 2, … N in order is what any program numbers automatically: used as is (the same numbers
  // come out unlocked). Only production numbers are frozen: letters (12A, A1, 12.1), gaps or another order.
  const plain = all && blocks.filter((b) => b.type === 'scene').every((b, i) => numbers[b.id] === String(i + 1));
  const sceneLock = all && !plain ? { locked: true, numbers } : null;

  const tp = kid(kid(fd, 'TitlePage'), 'Content');
  const meta = tp ? titleMeta(kids(tp, 'Paragraph').flatMap((q) => paraText(q).split('\n').map((text) => ({ align: q.attrs.Alignment ?? '', text })))) : {};
  return { meta, blocks, sceneLock, plainNumbers: plain, numbered, scenes, unknown };
}

/** What the import should tell the user (null = nothing). */
export function importNote(p: ParsedFdx): string | null {
  const parts: string[] = [];
  if (p.numbered > 0 && !p.sceneLock && !p.plainNumbers) parts.push(`Čísla scén ze souboru mělo ${p.numbered} z ${p.scenes} scén${p.numbered === p.scenes ? ' (některá se opakovala)' : ''} – čísla nejsou zamčená, scény se číslují 1, 2, 3 …`);
  if (p.unknown > 0) parts.push(p.unknown === 1 ? '1 odstavec neznámého typu je ve scénáři jako akce.' : `${p.unknown} ${p.unknown < 5 ? 'odstavce' : 'odstavců'} neznámého typu ${p.unknown < 5 ? 'jsou' : 'je'} ve scénáři jako akce.`);
  return parts.length ? parts.join('\n') : null;
}

// ------------------------------------------------------------------ export

const FDX_TYPE: Record<ElementType, string> = {
  scene: 'Scene Heading',
  action: 'Action',
  character: 'Character',
  parenthetical: 'Parenthetical',
  dialogue: 'Dialogue',
  transition: 'Transition',
  shot: 'Shot',
  general: 'General',
  act: 'New Act',
};

/** Text safe inside XML: no characters XML forbids, markup escaped. */
export function xmlText(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (!validChar(c)) continue;
    out += ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : ch;
  }
  return out;
}

const para = (type: string, text: string, extra = '', inner = '') => `    <Paragraph Type="${type}"${extra}>${inner}<Text>${xmlText(text)}</Text></Paragraph>`;

/** The screenplay as Final Draft XML. Locked scene numbers go out as `Number`. */
export function toFdx(meta: TitleMeta, blocks: Block[], lock?: SceneLock): string {
  const labels = lock?.locked ? sceneLabels(blocks, lockScenes(blocks, lock)) : null;
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8" standalone="no" ?>', '<FinalDraft DocumentType="Script" Template="No" Version="5">', '  <Content>'];
  for (const b of blocks) {
    if (b.type === 'scene') {
      const no = labels?.get(b.id);
      const summary = b.synopsis?.trim() ? `<SceneProperties><Summary><Paragraph><Text>${xmlText(b.synopsis.trim())}</Text></Paragraph></Summary></SceneProperties>` : '';
      out.push(para(FDX_TYPE.scene, b.text.toUpperCase(), no ? ` Number="${xmlText(no)}"` : '', summary));
    } else {
      // Cues, transitions, shots and act breaks in capitals, as the editor shows them (other programs may not set AllCaps).
      const text = b.type === 'character' || b.type === 'transition' || b.type === 'shot' || b.type === 'act' ? b.text.toUpperCase() : b.text;
      // The end of an act back as Final Draft's „End of Act“ (no new page there either, #297 G4).
      out.push(para(b.type === 'act' && ACT_END_RE.test(b.text) ? 'End of Act' : FDX_TYPE[b.type] ?? 'Action', text));
    }
  }
  out.push('  </Content>');
  const tp: [string, string][] = [
    ['Center', meta.title],
    ['Center', meta.credit],
    ['Center', meta.author],
    ['Center', meta.source],
    ['Right', meta.draftDate],
    ['Left', meta.contact],
  ];
  // A title page only with something more than the credit (every project has „Scénář“ by default).
  if (tp.some(([, v]) => v?.trim() && v !== meta.credit)) {
    out.push('  <TitlePage>', '    <Content>');
    for (const [align, v] of tp) {
      for (const line of (v ?? '').trim().split('\n')) if (line.trim()) out.push(`      <Paragraph Alignment="${align}" Type="General"><Text>${xmlText(line.trim())}</Text></Paragraph>`);
    }
    out.push('    </Content>', '  </TitlePage>');
  }
  out.push('</FinalDraft>');
  return out.join('\n') + '\n';
}
