// The shared project as this machine's local database has it: where the places of the marks are, who wrote them and when.
// Reads only. Needs yjs: npm install --prefix "$RUNNER_TEMP/yj" yjs@13.6.33
import { createRequire } from 'node:module'; const Y = createRequire(process.env.RUNNER_TEMP + '/yj/x.js')('yjs');
const API = 'http://127.0.0.1:8080/v1/projects/demo-aidraft/databases/(default)/documents/';
const all = async (path) => { const out = []; let t = ''; do { const r = await fetch(`${API}${path}?pageSize=300${t ? '&pageToken=' + encodeURIComponent(t) : ''}`, { headers: { authorization: 'Bearer owner' } }); if (!r.ok) throw new Error('databáze: ' + r.status); const j = await r.json(); out.push(...(j.documents ?? [])); t = j.nextPageToken ?? ''; } while (t); return out; };
const COLS = { notes: 'poznámka', rcite: 'citace', bmark: 'rozpis' };
/** Follows one project: zapisy = every change of a place { t, co, odst, z, na, kdo }; misto(id) = the stored places in a paragraph. */
export async function sleduj(title, jmena) {
  const pid = (await all('projects')).find((d) => d.fields?.title?.stringValue === title)?.name.split('/').pop(); if (!pid) throw new Error('sdílený projekt v databázi není');
  const doc = new Y.Doc(), seen = new Set(), who = new Map(), zapisy = []; let ver = null, last = new Map(), jede = true;
  const mista = () => { const o = new Map(); for (const c of Object.keys(COLS)) for (const [k, v] of doc.getMap(c).entries()) { try { const x = JSON.parse(v); o.set(c + '/' + k, { co: COLS[c], odst: x.blockId, start: x.start, end: x.end }); } catch {} } return o; };
  const rozdil = (t, client) => { const now = mista(); for (const [k, v] of now) { const w = last.get(k); if (w && w.start !== v.start) zapisy.push({ t, co: v.co, odst: v.odst, z: w.start, na: v.start, client }); } last = now; };
  const tik = async () => {
    const [p, lide] = [(await all('projects')).find((d) => d.name.endsWith('/' + pid)), await all(`projects/${pid}/presence`)]; for (const d of lide) who.set(d.name.split('/').pop(), jmena[d.fields?.uid?.stringValue] ?? '?');
    const ups = await all(`projects/${pid}/updates`); const v = p?.fields?.stateVersion?.stringValue ?? '';
    if (v !== ver) { const ch = (await all(`projects/${pid}/state`)).filter((d) => d.fields?.v?.stringValue === v).sort((a, b) => Number(a.fields.i.integerValue) - Number(b.fields.i.integerValue)); if (ch.length) { Y.applyUpdate(doc, Buffer.concat(ch.map((d) => Buffer.from(d.fields.data.bytesValue, 'base64')))); rozdil(Date.now(), ''); } ver = v; }
    for (const d of ups.filter((d) => !seen.has(d.name)).sort((a, b) => (a.createTime < b.createTime ? -1 : 1))) { seen.add(d.name); const u = d.fields?.u?.bytesValue; if (!u) continue; Y.applyUpdate(doc, Buffer.from(u, 'base64')); rozdil(Date.parse(d.createTime), d.fields.client?.stringValue ?? ''); }
  };
  await tik(); const smycka = (async () => { while (jede) { await new Promise((r) => setTimeout(r, 2000)); if (jede) await tik().catch((e) => console.log('databáze:', e.message)); } })();
  const text = (id) => doc.getArray('blocks').toArray().find((m) => m.get('id') === id)?.get('text')?.toString() ?? '(není)';
  return {
    tik, kdo: (c) => who.get(c) ?? '?', zapisy, text,
    /** In the form kde() reads: { t, sn, cite, bd } with [start, the words there]. */
    misto: (id) => { const t = text(id); const l = (co) => [...mista().values()].filter((x) => x.odst === id && x.co === co).map((x) => [x.start, t.slice(x.start, x.end)]); return { t, sn: l('poznámka'), cite: l('citace'), bd: l('rozpis') }; },
    konec: async () => { jede = false; await smycka; },
  };
}
