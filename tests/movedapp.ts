// Windows of the app with one shared project, for the suites of a moved scene (#769).
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { newProject, type Block, type Project } from '../src/types';

export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
export const START = 'Ráno je tma';
export const base = (): Project => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN', synopsis: START, color: '#111111' },
    { id: 'x1', type: 'action', text: 'Prší.' },
    { id: 's2', type: 'scene', text: 'EXT. ULICE - NOC' },
    { id: 'x2', type: 'action', text: 'Sněží.' },
    { id: 's3', type: 'scene', text: 'INT. KINO - DEN' },
  ]);
  p.meta.title = 'Film';
  return p;
};

/** A window of the app: what the project here has is sent before every read. */
export class App {
  e = new SyncEngine();
  p: Project = base();
  private anc;
  constructor(client: number, private rows = new Map<string, AncestorRow>()) {
    this.e.doc.clientID = client;
    this.anc = watchOverwrites(this.e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) }).ancestors;
  }
  push() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
  }
  read() {
    this.push();
    this.p = clone(this.e.read(base()));
  }
  get(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
  }
  /** An edit; what is new with it. */
  edit(f: (p: Project) => void): Uint8Array {
    const had = Y.encodeStateVector(this.e.doc);
    f(this.p);
    this.push();
    return Y.encodeStateAsUpdate(this.e.doc, had);
  }
  restart(client: number): App {
    const n = new App(client, this.rows);
    n.anc.load([...this.rows.values()]);
    n.get(Y.encodeStateAsUpdate(this.e.doc));
    n.p = clone(n.e.read(base()));
    return n;
  }
}
export const converge = (...apps: App[]): boolean => {
  for (let n = 0; n < 8; n++) {
    let writes = 0;
    const off = apps.map((d) => {
      const f = () => void writes++;
      d.e.doc.on('update', f);
      return () => d.e.doc.off('update', f);
    });
    for (const x of apps) for (const y of apps) if (x !== y) y.get(Y.encodeStateAsUpdate(x.e.doc, Y.encodeStateVector(y.e.doc)));
    for (const d of apps) d.read();
    off.forEach((o) => o());
    if (!writes) return true;
  }
  return false;
};
export const scene = (p: Project): Block => p.blocks.find((x) => x.id === 's1')!;
