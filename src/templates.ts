/** Starting points offered by the Projects Hub. */
import { Block, ElementType, emptyBoard, newProject, plotMirror, Project, uid } from './types';
import { sampleBlocks } from './sample';
import { newSeason } from './season';
import { localKeyOfPath } from './newerseen';
import { localLockKey } from './local/projectlock';

export type TemplateId = 'film' | 'game' | 'sample' | 'series';

export const TEMPLATES: { id: TemplateId; name: string; description: string }[] = [
  { id: 'film', name: 'Film / seriál', description: 'Prázdný scénář s první scénou.' },
  { id: 'game', name: 'Videohra', description: 'Záhlaví GAMEPLAY. a CINEMATIC., Beat Board s linkami Příběh, Gameplay a Postavy.' },
  { id: 'sample', name: 'Ukázka', description: 'Krátký vzorový scénář na vyzkoušení.' },
  { id: 'series', name: 'Série (TV)', description: 'Osnova sezóny: sloupec na epizodu, dějové linky a bible série; scénáře epizod z ní vytvoříte jedním příkazem.' },
];

const b = (type: ElementType, text: string): Block => ({ id: uid(), type, text });

export function templateProject(id: TemplateId, title: string): Project {
  let p: Project;
  switch (id) {
    case 'game':
      p = newProject([
        b('scene', 'CINEMATIC. ÚVOD - NOC'),
        b('action', ''),
        b('scene', 'GAMEPLAY. PRVNÍ ÚROVEŇ - DEN'),
        b('action', ''),
      ]);
      p.beatBoard = emptyBoard('game');
      // A game's lines only (D-132): Příběh, Gameplay, Postavy – no film plot lines.
      p.plotLines = plotMirror(p.beatBoard.lanes);
      break;
    case 'sample':
      p = newProject(sampleBlocks());
      break;
    case 'series':
      p = newSeason(title);
      break;
    default:
      p = newProject([b('scene', '')]);
  }
  p.meta.title = title.trim() || (id === 'sample' ? 'Ukázkový scénář' : '');
  return p;
}

// ------------------------------------------------------------------ recent local files (desktop)

export interface RecentFile {
  path: string;
  name: string;
  at: number;
}

const RECENT_KEY = 'aidraft.recent';

export function recentFiles(): RecentFile[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as RecentFile[];
    return Array.isArray(list) ? list.filter((r) => r && r.path) : [];
  } catch {
    return [];
  }
}

/** The Projects page lists the file by itself: in a folder right in Documents/AIDraft (`base`) – not deeper (#848). */
export function listedItself(path: string, base: string): boolean {
  const [file, root] = [localLockKey(path, ''), `${localLockKey(base, '')}/`];
  return file.startsWith(root) && file.slice(root.length).split('/').length === 2;
}

export function addRecent(path: string, name: string) {
  // (Once, however its path was written.)
  const key = localLockKey(path, '');
  const list = [{ path, name, at: Date.now() }, ...recentFiles().filter((r) => localLockKey(r.path, '') !== key)].slice(0, 8);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

/** The project moved (renamed; `from`, `to` its location keys): the list names its new place (#822). */
export function moveRecent(from: string, to: string) {
  const list = recentFiles();
  const r = list.find((x) => localKeyOfPath(x.path) === from);
  if (!r) return;
  const i = to.lastIndexOf('/');
  const sep = r.path.includes('\\') ? '\\' : '/';
  const path = to.slice('local:'.length, i).replace(/[\\/]$/, '') + sep + to.slice(i + 1);
  const next = list.filter((x) => x === r || x.path !== path).map((x) => (x === r ? { ...x, path, name: to.slice(i + 1) } : x));
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

export function removeRecent(path: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recentFiles().filter((r) => r.path !== path)));
  } catch {
    /* ignore */
  }
}
