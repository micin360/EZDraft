/**
 * Causality (.cau) import: a Causality project is JSON with snippets (the screenplay text as small
 * HTML paragraphs) placed on a timeline. The timeline order is a linked list in `orderLinks`, the
 * text of a snippet hangs off its `BeatObject` (beat → active snippet).
 *
 * Only the screenplay itself is imported (scenes, action, dialogue); Causality's research,
 * whiteboard and beat metadata beyond the scene synopsis are left out.
 */
import { Block, ElementType, TitleMeta, uid } from './types';

interface CauLink {
  id1: string;
  id2: string;
}

interface CauSnippet {
  content?: string;
  sceneIntExt?: string;
  sceneLocation?: string;
  sceneTime?: string;
  forceSceneHeading?: boolean;
  versionName?: string;
}

interface CauBeat {
  name?: string;
  synopsis?: string;
}

interface CauDoc {
  formatVersion?: number;
  objects?: {
    snippets?: Record<string, CauSnippet>;
    beatObjects?: Record<string, CauBeat>;
  };
  objectLinks?: Record<string, CauLink[]>;
  orderLinks?: { timeslices?: CauLink[] };
}

export interface ParsedCausality {
  meta: Partial<TitleMeta>;
  blocks: Block[];
}

/** A cheap check used before the real parse (the extension alone is not enough for files renamed). */
export function looksLikeCausality(name: string, content: string): boolean {
  if (/\.cau$/i.test(name)) return true;
  const start = content.trimStart();
  return start.startsWith('{') && /"formatVersion"\s*:/.test(start) && /"snippets"\s*:/.test(start);
}

export function parseCausality(src: string): ParsedCausality {
  const doc = JSON.parse(src) as CauDoc;
  const snippets = doc?.objects?.snippets;
  if (!snippets || typeof snippets !== 'object') throw new Error('Soubor Causality neobsahuje scénář (chybí snippets).');

  const ordered = orderedSnippets(doc, snippets);
  const blocks: Block[] = [];
  let scenes = 0;

  for (const { snippet, beat } of ordered) {
    const heading = sceneHeading(snippet);
    let scene: Block | null = null;
    if (heading) {
      scene = { id: uid(), type: 'scene', text: heading };
      const synopsis = (beat?.synopsis || beat?.name || '').trim();
      if (synopsis) scene.synopsis = synopsis;
      blocks.push(scene);
      scenes++;
    }
    for (const p of paragraphs(snippet.content ?? '')) blocks.push({ id: uid(), type: p.type, text: p.text });
  }

  // An empty heading before the first scene is a valid preamble; a project with no scene heading at
  // all still needs one so the editor and the scene list have somewhere to start.
  if (!scenes) blocks.unshift({ id: uid(), type: 'scene', text: '' });

  return { meta: {}, blocks };
}

function orderedSnippets(doc: CauDoc, snippets: Record<string, CauSnippet>): { snippet: CauSnippet; beat?: CauBeat }[] {
  const links = doc.objectLinks ?? {};
  const chain = doc.orderLinks?.timeslices ?? [];
  const next = new Map(chain.map((l) => [l.id1, l.id2]));
  const hasPrev = new Set(chain.map((l) => l.id2));
  const first = chain.map((l) => l.id1).find((id) => !hasPrev.has(id));
  const tsToBeat = new Map((links['BeatObject.timeslice'] ?? []).map((l) => [l.id2, l.id1]));
  const beatToSnippet = new Map((links['BeatObject.activeSnippet'] ?? []).map((l) => [l.id1, l.id2]));
  const beats = doc.objects?.beatObjects ?? {};

  const out: { snippet: CauSnippet; beat?: CauBeat }[] = [];
  const seen = new Set<string>();
  let cur = first;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const beatId = tsToBeat.get(cur);
    const snippetId = beatId ? beatToSnippet.get(beatId) : undefined;
    const snippet = snippetId ? snippets[snippetId] : undefined;
    if (snippet) out.push({ snippet, beat: beatId ? beats[beatId] : undefined });
    cur = next.get(cur);
  }

  // A file without usable order links: keep the stored order rather than losing the screenplay.
  if (!out.length) for (const snippet of Object.values(snippets)) out.push({ snippet });
  return out;
}

function sceneHeading(s: CauSnippet): string {
  const prefix = (s.sceneIntExt ?? '').trim().toUpperCase();
  const location = (s.sceneLocation ?? '').trim();
  const time = (s.sceneTime ?? '').trim();
  if (!prefix && !location) return '';
  const head = [prefix ? (prefix.endsWith('.') ? prefix : `${prefix}.`) : '', location].filter(Boolean).join(' ');
  return time ? `${head} - ${time}` : head;
}

const P_RE = /<p\b[^>]*\bclass="([^"]+)"[^>]*>([\s\S]*?)<\/p>/gi;
const TYPE: Record<string, ElementType> = {
  action: 'action',
  character: 'character',
  dialogue: 'dialogue',
  parenthetical: 'parenthetical',
  transition: 'transition',
};

function paragraphs(html: string): { type: ElementType; text: string }[] {
  const out: { type: ElementType; text: string }[] = [];
  for (const m of html.matchAll(P_RE)) {
    const text = decodeHtml(m[2].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')).trim();
    if (text) out.push({ type: TYPE[m[1].toLowerCase()] ?? 'action', text });
  }
  if (!out.length) {
    const text = decodeHtml(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')).trim();
    if (text) out.push({ type: 'action', text });
  }
  return out;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}
