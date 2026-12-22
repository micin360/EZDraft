// One format number (D-185): every project this app writes carries it as its write level – files, copies,
// backups, merges of files and the shared document; a higher one is read-only here; older files open
// without loss. And the shape guard: the shape of the saved project and of the shared document is recorded
// beside the number (tests/fixtures/format-shape.json) – a change of the shape without a new number fails.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as Y from 'yjs';
import { FORMAT_LEVEL } from '../src/format';
import { APP_LEVEL, contentLevel, copyRev, NewerVersion, nextRev, tooNew, tooNewJson, withContentLevelJson, writeLevelOf } from '../src/caps';
import { ELEMENT_ORDER, newProject, normalizeProject, type Project } from '../src/types';
import { COLLECTIONS, docWriteLevel, projectEntries, SyncEngine } from '../src/cloud/engine';
import { IMAGE_COLLECTIONS, REF_COLLECTIONS } from '../src/cloud/doclayout';
import { merge3 } from '../src/local/merge';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- one number
eq('the app level is the format number', APP_LEVEL, FORMAT_LEVEL);
eq('… at least the last level by feature (13, D-153)', FORMAT_LEVEL >= 13, true);

// ---- older files open without loss and are saved at the format number
{
  const old = {
    format: 'aidraft',
    version: 1,
    blocks: [
      { id: 'a', type: 'scene', text: 'INT. KUCHYNĚ - DEN' },
      { id: 'b', type: 'action', text: 'Petr vaří.' },
    ],
    notes: [{ id: 'n1', blockId: 'b', start: 0, end: 4, text: 'Kratší?', created: 1 }],
  };
  const p = normalizeProject(JSON.parse(JSON.stringify(old)));
  eq('an app before levels: the script and notes kept', [p.blocks.map((b) => [b.id, b.type, b.text]), p.notes.map((n) => n.text), writeLevelOf(p), tooNew(p)], [old.blocks.map((b) => [b.id, b.type, b.text]), ['Kratší?'], 1, false]);
  const rev = nextRev(p, 5);
  eq('… saved here: lv and rw = the format number', [rev.lv, rev.rw, rev.version], [APP_LEVEL, APP_LEVEL, 1]);
  for (const [lv, rw] of [[5, 5], [8, 8], [9, 5], [13, 13]]) {
    const q = normalizeProject({ ...old, rev: { updatedAt: 1, version: 3, lv, rw } });
    eq(`a file of level ${lv} (rw ${rw}): opened for writing, saved at the format number`, [tooNew(q), q.blocks.length, nextRev(q, 5).rw, nextRev(q, 5).version], [false, 2, APP_LEVEL, 4]);
  }
  eq('a project without any new part: contentLevel = the format number', [contentLevel(p), contentLevel(newProject()), contentLevel(null)], [APP_LEVEL, APP_LEVEL, 0]);
  eq('a copy (conflict copy, version, „Uložit jako“ on the web): raised to the format number', copyRev(p)?.rw, APP_LEVEL);
  const json = JSON.stringify({ ...old, rev: { updatedAt: 3, version: 4, lv: 5, rw: 5 }, extra: 1 });
  const out = JSON.parse(withContentLevelJson(json)) as { rev: { rw: number; lv: number }; extra: number; blocks: unknown };
  eq('a backup / unsent changes / a device copy downloaded: rw raised, the rest as it was', [out.rev.rw, out.rev.lv, out.extra, out.blocks], [APP_LEVEL, 5, 1, old.blocks]);
}

// ---- a higher number: read-only here
{
  const newer = { format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'x' }], rev: { updatedAt: 1, version: 1, lv: APP_LEVEL + 1, rw: APP_LEVEL + 1 } };
  eq('a file of a newer format: read-only (tooNew)', [tooNewJson(JSON.stringify(newer)), tooNew(normalizeProject(newer))], [true, true]);
  eq('… one of a newer app at this format: writable', tooNewJson(JSON.stringify({ ...newer, rev: { ...newer.rev, lv: APP_LEVEL + 1, rw: APP_LEVEL } })), false);
  const base = normalizeProject({ ...newer, rev: { updatedAt: 1, version: 1, lv: APP_LEVEL, rw: APP_LEVEL } });
  let refused = false;
  try {
    merge3(base, base, normalizeProject(newer));
  } catch (e) {
    refused = e instanceof NewerVersion;
  }
  eq('… never merged into (NewerVersion)', refused, true);
}

// ---- merging files: written at the format number
{
  const at = (rw: number, text: string): Project => normalizeProject({ format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text }], rev: { updatedAt: 1, version: 2, lv: rw, rw } });
  const m = merge3(at(5, 'Petr vaří.'), at(5, 'Petr vaří polévku.'), at(5, 'Petr rychle vaří.'));
  eq('a merge of two older versions: the text merged, rw = the format number', [m.project.blocks[0].text, m.project.rev?.rw], ['Petr rychle vaří polévku.', APP_LEVEL]);
}

// ---- the shared document
{
  const owner = new SyncEngine('inline');
  const p = newProject([{ id: 'a', type: 'action', text: 'Petr vaří.' }]);
  owner.seed(p);
  eq('a document seeded here: f/rw = the format number', docWriteLevel(owner.doc), APP_LEVEL);

  // A document an older app wrote (one list of lines, level 5).
  const older = new Y.Doc();
  Y.applyUpdate(older, Y.encodeStateAsUpdate(owner.doc));
  older.getMap('f').set('rw', JSON.stringify(5));
  const e = new SyncEngine('inline');
  Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(older));
  const seen = e.read(p);
  eq('(setup) an older document: level 5, the project writable here', [e.writeLevel(), tooNew(seen)], [5, false]);
  const updates: Uint8Array[] = [];
  e.doc.on('update', (u: Uint8Array) => updates.push(u));
  e.pushData(seen);
  e.pushBlocks(seen.blocks);
  eq('merely open (nothing changed): the level stays, nothing written', [docWriteLevel(e.doc), updates.length], [5, 0]);
  e.pushBlocks([{ ...seen.blocks[0], text: 'Petr vaří polévku.' }]);
  eq('an edit of the script: f/rw = the format number, in one update with the edit', [docWriteLevel(e.doc), updates.length], [APP_LEVEL, 1]);
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(older));
  Y.applyUpdate(peer, updates[0]);
  eq('… an older client gets the lock with the text, never the text alone', [docWriteLevel(peer), (peer.getArray('blocks').get(0) as Y.Map<unknown>).get('text')?.toString()], [APP_LEVEL, 'Petr vaří polévku.']);

  const f = new SyncEngine('inline');
  Y.applyUpdate(f.doc, Y.encodeStateAsUpdate(older));
  const s2 = f.read(p);
  updates.length = 0;
  f.doc.on('update', (u: Uint8Array) => updates.push(u));
  f.pushData({ ...s2, meta: { ...s2.meta, title: 'Nový název' } });
  eq('an edit of the rest (title): f/rw = the format number, in one update', [docWriteLevel(f.doc), updates.length], [APP_LEVEL, 1]);

  const newer = new SyncEngine('inline');
  Y.applyUpdate(newer.doc, Y.encodeStateAsUpdate(owner.doc));
  newer.doc.getMap('f').set('rw', JSON.stringify(APP_LEVEL + 1));
  newer.read(p);
  // Read-only by the document's level (CloudController.docTooNew / canWrite, session NotReady – #140).
  eq('a document of a newer format: its level read, above this app (read-only here)', [newer.writeLevel(), docWriteLevel(newer.doc) > APP_LEVEL], [APP_LEVEL + 1, true]);
}

// ---- the shape guard: the saved project and the shared document, recorded with the format number
type Shape = Record<string, string[]>;
function projectShape(): Shape {
  const ts = createRequire(join(process.cwd(), 'package.json'))('typescript') as typeof import('typescript');
  const file = join(process.cwd(), 'src', 'types.ts');
  const prog = ts.createProgram([file], { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, noEmit: true });
  const c = prog.getTypeChecker();
  const sf = prog.getSourceFile(file)!;
  let root: import('typescript').Type | undefined;
  ts.forEachChild(sf, (n) => {
    if (ts.isInterfaceDeclaration(n) && n.name.text === 'Project') root = c.getTypeAtLocation(n);
  });
  const out: Shape = {};
  // The object types a property holds (arrays and records by their items; tuples and functions are values).
  const objects = (t: import('typescript').Type): import('typescript').Type[] => {
    t = c.getNonNullableType(t);
    if (t.isUnion()) return t.types.flatMap(objects);
    if (c.isArrayType(t)) return objects(c.getTypeArguments(t as import('typescript').TypeReference)[0]).map((x) => x);
    if (c.isTupleType(t) || !(t.flags & ts.TypeFlags.Object) || t.getCallSignatures().length) return [];
    return [t];
  };
  const literals = (t: import('typescript').Type): string[] => {
    t = c.getNonNullableType(t);
    const parts = t.isUnion() ? t.types : [t];
    return parts.every((x) => x.isStringLiteral()) ? parts.map((x) => (x as import('typescript').StringLiteralType).value).sort() : [];
  };
  const walk = (t: import('typescript').Type, path: string, depth: number) => {
    const props = c.getPropertiesOfType(t);
    const index = t.getStringIndexType();
    if (!props.length && index) {
      objects(index).forEach((x, i, all) => walk(x, `${path}[*]${all.length > 1 ? `#${i}` : ''}`, depth + 1));
      return;
    }
    if (!props.length || out[path] || depth > 8) return;
    out[path] = props.map((p) => p.name).sort();
    for (const p of props) {
      const pt = c.getTypeOfSymbolAtLocation(p, sf);
      const vals = literals(pt);
      if (vals.length) out[`${path}.${p.name}=`] = vals;
      objects(pt).forEach((x, i, all) => walk(x, `${path}.${p.name}${all.length > 1 ? `#${i}` : ''}`, depth + 1));
    }
  };
  walk(root!, 'Project', 0);
  return out;
}
function docShape(): Shape {
  const engine = readFileSync(join(process.cwd(), 'src', 'cloud', 'engine.ts'), 'utf8');
  return {
    'doc.collections': [...COLLECTIONS, ...REF_COLLECTIONS, ...IMAGE_COLLECTIONS].filter((c, i, a) => a.indexOf(c) === i).sort(),
    'doc.f': [...new Set([...engine.matchAll(/'f\/(\w+)'/g)].map((m) => m[1]))].sort(),
    'doc.entries': [...new Set([...projectEntries(newProject([{ id: 'a', type: 'action', text: 'x' }])).keys()].map((k) => k.split('/')[0]))].sort(),
    'elements': [...ELEMENT_ORDER].sort(),
  };
}
{
  const shape: Shape = { ...projectShape(), ...docShape() };
  const fixture = join(process.cwd(), 'tests', 'fixtures', 'format-shape.json');
  const saved = existsSync(fixture) ? (JSON.parse(readFileSync(fixture, 'utf8')) as { level: number; shape: Shape }) : null;
  // A new number (assigned by the coordinator, D-188): the session's PR raises FORMAT_LEVEL and writes the shape
  // on GitHub (gh workflow run gate.yml --ref <branch> -f shape=true = FORMAT_SHAPE_WRITE=1) – never at the same number.
  if (process.env.FORMAT_SHAPE_WRITE === '1') {
    if (saved && saved.level >= FORMAT_LEVEL) {
      console.log(`FAIL the shape is written only with a new format number (recorded ${saved.level}, FORMAT_LEVEL ${FORMAT_LEVEL}): raise FORMAT_LEVEL in src/format.ts first`);
      fails++;
    } else {
      writeFileSync(fixture, `${JSON.stringify({ level: FORMAT_LEVEL, shape }, null, 1)}\n`);
      console.log(`OK   the shape written for format ${FORMAT_LEVEL}`);
    }
  } else {
    eq('the shape is recorded for this format number', saved?.level, FORMAT_LEVEL);
    const keys = [...new Set([...Object.keys(shape), ...Object.keys(saved?.shape ?? {})])].sort();
    const changed = keys.filter((k) => JSON.stringify(shape[k] ?? null) !== JSON.stringify(saved?.shape[k] ?? null));
    const detail = changed.map((k) => {
      const now = new Set(shape[k] ?? []);
      const was = new Set(saved?.shape[k] ?? []);
      const add = [...now].filter((x) => !was.has(x));
      const del = [...was].filter((x) => !now.has(x));
      return `${k}${add.length ? ` +${add.join(',')}` : ''}${del.length ? ` -${del.join(',')}` : ''}${!shape[k] ? ' (gone)' : !saved?.shape[k] ? ' (new)' : ''}`;
    });
    // A failure here = the format changed: the PR says „Formát: ano“; once the coordinator assigns the number, the
    // PR raises FORMAT_LEVEL in src/format.ts to it and records the shape (-f shape=true) – D-185, D-188.
    eq('the saved project and the shared document have the shape recorded for this number (else: „Formát: ano“ – with the number from the coordinator the PR raises FORMAT_LEVEL and records the shape via -f shape=true, D-188)', detail, []);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
