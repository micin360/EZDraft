/**
 * Fountain (https://fountain.io) import / export.
 * Supports: title page, scene headings (incl. forced "."), action (incl. forced "!"),
 * characters (incl. forced "@", dual dialogue "^"), parentheticals, dialogue,
 * transitions (incl. forced ">"), centered text, synopses ("="), sections ("#"),
 * notes ([[ ]]), boneyard (/* *\/) and page breaks (===).
 */
import { Block, ElementType, TitleMeta, uid } from './types';
import { FOUNTAIN_SCENE_RE, SCENE_RE } from './scenes';

const TITLE_KEYS: Record<string, keyof TitleMeta> = {
  title: 'title',
  credit: 'credit',
  author: 'author',
  authors: 'author',
  source: 'source',
  'draft date': 'draftDate',
  date: 'draftDate',
  contact: 'contact',
};
const KNOWN_KEYS = new Set([...Object.keys(TITLE_KEYS), 'copyright', 'notes', 'revision', 'contact info']);

const hasLetter = (s: string) => /\p{L}/u.test(s);
const isAllCaps = (s: string) => hasLetter(s) && s === s.toUpperCase();
const stripEmphasis = (s: string) => s.replace(/(\*{1,3}|_)(.+?)\1/g, '$2');
const stripSceneNumber = (s: string) => s.replace(/\s*#[^#]*#\s*$/, '');

function isCharacterCue(t: string): boolean {
  const name = t
    .replace(/\s*\^$/, '')
    .replace(/\(.*\)\s*$/, '')
    .trim();
  return name.length > 0 && isAllCaps(name);
}

export interface ParsedFountain {
  meta: Partial<TitleMeta>;
  blocks: Block[];
  /** Notes `[[ ]]` with the element they were in (or after) – only with `{ notes: true }` (#301). */
  notes: { blockId: string; text: string }[];
}

/** A note's place in the text while parsing (private-use characters, never in a script). */
const NOTE_AT = /\uE010(\d+)\uE011/g;
const HAS_NOTE = /\uE010\d+\uE011/;
/** Characters of one imported note. */
const NOTE_MAX = 10_000;

export function parseFountain(src: string, opts: { notes?: boolean } = {}): ParsedFountain {
  let text = src.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\uE010\uE011]/g, '');
  text = text.replace(/\/\*[\s\S]*?\*\//g, ''); // boneyard
  const found: string[] = [];
  // Notes: dropped, or (an import, #301) kept as a mark where they were – one line, so the layout of the rest stays.
  text = text.replace(/\[\[([\s\S]*?)\]\]/g, (_, n: string) => {
    if (!opts.notes) return '';
    const t = n.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
    return t ? `\uE010${found.push(t) - 1}\uE011` : '';
  });
  const lines = text.split('\n');
  const meta: Partial<TitleMeta> = {};
  let i = 0;

  // ---- Title page ----
  const first = lines.findIndex((l) => l.trim() !== '');
  const tm = first >= 0 ? lines[first].match(/^\s*([A-Za-z][A-Za-z ]*?)\s*:(.*)$/) : null;
  if (tm && KNOWN_KEYS.has(tm[1].toLowerCase())) {
    let key: keyof TitleMeta | null = null;
    for (i = first; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim() === '') break;
      const m = l.match(/^([A-Za-z][A-Za-z ]*?)\s*:(.*)$/);
      let value: string;
      if (m && !/^\s/.test(l)) {
        key = TITLE_KEYS[m[1].toLowerCase()] ?? null;
        value = m[2];
      } else {
        value = l;
      }
      const v = stripEmphasis(value.replace(NOTE_AT, '').trim());
      if (key && v) meta[key] = meta[key] ? `${meta[key]}\n${v}` : v;
    }
  }

  // ---- Body ----
  const blocks: Block[] = [];
  const push = (type: ElementType, t: string): Block => {
    const b: Block = { id: uid(), type, text: t };
    blocks.push(b);
    return b;
  };
  let prevBlank = true;
  let inDialogue = false;
  let lastScene: Block | null = null;

  for (; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    const last = blocks[blocks.length - 1];

    if (t === '') {
      // A line with two spaces keeps a dialogue block going.
      if (inDialogue && raw.length >= 2 && last?.type === 'dialogue') {
        last.text += '\n';
        continue;
      }
      inDialogue = false;
      prevBlank = true;
      continue;
    }
    const nextBlank = i + 1 >= lines.length || lines[i + 1].trim() === '';

    if (inDialogue) {
      if (/^\(.*\)$/.test(t)) push('parenthetical', t);
      else if (last && last.type === 'dialogue') last.text += '\n' + t;
      else push('dialogue', t.replace(/^~\s*/, ''));
      prevBlank = false;
      continue;
    }

    if (/^={3,}$/.test(t)) {
      prevBlank = true;
      continue;
    }
    if (t.startsWith('#')) {
      prevBlank = true;
      continue;
    }
    if (/^=(?!=)/.test(t)) {
      const syn = t.slice(1).trim();
      if (lastScene && syn) lastScene.synopsis = lastScene.synopsis ? `${lastScene.synopsis}\n${syn}` : syn;
      continue;
    }
    if (prevBlank && /^\.[^.]/.test(t)) {
      lastScene = push('scene', stripSceneNumber(t.slice(1).trim()));
      prevBlank = false;
      continue;
    }
    if (prevBlank && SCENE_RE.test(t)) {
      lastScene = push('scene', stripSceneNumber(t));
      prevBlank = false;
      continue;
    }
    if (t.startsWith('>') && t.endsWith('<')) {
      push('action', t.slice(1, -1).trim());
      prevBlank = false;
      continue;
    }
    if (t.startsWith('>')) {
      push('transition', t.slice(1).trim());
      prevBlank = false;
      continue;
    }
    if (prevBlank && nextBlank && isAllCaps(t) && t.endsWith(':')) {
      push('transition', t);
      prevBlank = false;
      continue;
    }
    if (t.startsWith('@') || (prevBlank && !nextBlank && !t.startsWith('!') && isCharacterCue(t))) {
      push('character', t.replace(/^@/, '').replace(/\s*\^$/, '').trim());
      inDialogue = true;
      prevBlank = false;
      continue;
    }

    const a = t.startsWith('!') ? t.slice(1) : t;
    if (!prevBlank && last && last.type === 'action') last.text += '\n' + a;
    else push('action', a);
    prevBlank = false;
  }

  const notes: ParsedFountain['notes'] = [];
  if (found.length) {
    // The marks out of the text; a note alone on its line belongs to the element before it (else after).
    const kept: Block[] = [];
    let orphan: number[] = [];
    for (const b of blocks) {
      const at: number[] = [];
      const clean = (t: string) => t.replace(NOTE_AT, (_, i: string) => (at.push(Number(i)), '')).replace(/[ ]{2,}/g, ' ').replace(/^[ \n]+|[ \n]+$/g, '');
      const had = HAS_NOTE.test(b.text) || (b.synopsis !== undefined && HAS_NOTE.test(b.synopsis));
      if (had) {
        b.text = clean(b.text);
        if (b.synopsis !== undefined) b.synopsis = clean(b.synopsis);
      }
      if (had && !b.text && b.type !== 'scene') {
        const prev = kept[kept.length - 1];
        if (prev) for (const i of at) notes.push({ blockId: prev.id, text: found[i] });
        else orphan.push(...at);
        continue;
      }
      kept.push(b);
      for (const i of [...orphan, ...at]) notes.push({ blockId: b.id, text: found[i] });
      orphan = [];
    }
    blocks.splice(0, blocks.length, ...kept);
  }
  return { meta, blocks, notes };
}

export function hasTitlePage(meta: TitleMeta): boolean {
  return !!(meta.title.trim() || meta.author.trim() || meta.contact.trim());
}

export function toFountain(meta: TitleMeta, blocks: Block[]): string {
  const out: string[] = [];

  if (hasTitlePage(meta)) {
    const tp: [string, string][] = [
      ['Title', meta.title],
      ['Credit', meta.credit],
      ['Author', meta.author],
      ['Source', meta.source],
      ['Draft date', meta.draftDate],
      ['Contact', meta.contact],
    ];
    for (const [k, v] of tp) {
      if (!v || !v.trim()) continue;
      const ls = v.trim().split('\n');
      if (ls.length === 1) out.push(`${k}: ${ls[0]}`);
      else {
        out.push(`${k}:`);
        for (const l of ls) out.push('    ' + l.trim());
      }
    }
    out.push('');
  }

  for (const b of blocks) {
    const text = b.text.replace(/\s+$/, '');
    if (!text.trim()) continue;
    const spaced = b.type !== 'dialogue' && b.type !== 'parenthetical';
    if (spaced && out.length && out[out.length - 1] !== '') out.push('');

    switch (b.type) {
      case 'scene': {
        const up = text.toUpperCase().replace(/\n/g, ' ');
        // GAMEPLAY./CINEMATIC. are not standard Fountain prefixes -> force them with "." for other apps.
        out.push(FOUNTAIN_SCENE_RE.test(up) ? up : '.' + up);
        if (b.synopsis?.trim()) {
          out.push('');
          for (const l of b.synopsis.trim().split('\n')) out.push('= ' + l);
        }
        break;
      }
      case 'action': {
        const ls = text.split('\n');
        const f = ls[0].trim();
        if (SCENE_RE.test(f) || isAllCaps(f) || /^[!@#~.>=[]/.test(f)) ls[0] = '!' + ls[0];
        out.push(...ls);
        break;
      }
      case 'character': {
        const up = text.toUpperCase().replace(/\n/g, ' ').trim();
        out.push(isCharacterCue(up) && !SCENE_RE.test(up) ? up : '@' + up);
        break;
      }
      case 'parenthetical': {
        let p = text.replace(/\n/g, ' ').trim();
        if (!p.startsWith('(')) p = '(' + p;
        if (!p.endsWith(')')) p += ')';
        out.push(p);
        break;
      }
      case 'dialogue':
        out.push(...text.split('\n').map((l) => (l.trim() === '' ? '  ' : l)));
        break;
      case 'transition': {
        const up = text.toUpperCase().replace(/\n/g, ' ').trim();
        out.push(/TO:$/.test(up) ? up : '> ' + up);
        break;
      }
    }
  }
  return out.join('\n') + '\n';
}
