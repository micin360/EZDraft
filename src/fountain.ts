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
}

/** Parts of a TV episode that are acts of their own – only as the whole centred line (no false acts). */
const ACT_NAMES = /^(?:TEASER|COLD OPEN|TAG|PROLOG|PROLOGUE|EPILOG|EPILOGUE)$/i;

/**
 * Centred Fountain text that names an act (#297): „AKT 2“, „1. AKT“, „KONEC AKTU“, „ACT ONE“, „END OF ACT
 * TWO“ – or exactly TEASER, COLD OPEN, TAG, PROLOG(UE), EPILOG(UE) (any case).
 */
export function isActText(t: string): boolean {
  if (ACT_NAMES.test(t.trim().replace(/\s+/g, ' '))) return true;
  return t.length <= 60 && /(?:^|[\s.])(?:AKT|AKTU|ACT)(?=$|[\s.:,])/i.test(t);
}

export function parseFountain(src: string): ParsedFountain {
  let text = src.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  text = text.replace(/\/\*[\s\S]*?\*\//g, ''); // boneyard
  text = text.replace(/\[\[[\s\S]*?\]\]/g, ''); // notes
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
      const v = stripEmphasis(value.trim());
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
      // Centred text: an act break when it names an act (#297, D-150 – „>AKT 2<“, „>END OF ACT ONE<“).
      const c = t.slice(1, -1).trim();
      push(isActText(c) ? 'act' : 'action', c);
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

  return { meta, blocks };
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
      case 'action':
      case 'general': {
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
      // Fountain has no shot (#297, D-150): forced action in capitals, read back as action. Every paragraph
      // of it forced (G4: a capital line after an empty one would be read as a character).
      case 'shot':
        out.push(...text.toUpperCase().split('\n').map((l, i, ls) => (l.trim() && (i === 0 || !ls[i - 1].trim()) ? '!' + l : l)));
        break;
      // An act break: centred text (read back as an act break when it names an act).
      case 'act':
        out.push('>' + text.toUpperCase().replace(/\n/g, ' ').trim() + '<');
        break;
    }
  }
  return out.join('\n') + '\n';
}
