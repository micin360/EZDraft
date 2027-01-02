// #817: the app of the one who writes ends right after the last letter; their marks stay on their words for who opens the project later.
// node s817.mjs <part:times,…> [rychle] – parts: pad (killed within 1 s, C on a clean device opens 3 minutes later), brzy (C opens at
// once: where the marks are, and how it goes on), oba (two write into one paragraph). rychle = short waits, to try the script only.
const E = process.env.EMU; const L = await import('file:///' + E + '/vic/l.mjs'); const { mist, panel, zdroj, dej } = await import('file:///' + E + '/vic/m805.mjs');
const { mys, konecMysi } = await import('file:///' + E + '/mys.mjs'); const { zapis } = await import('file:///' + E + '/zapis.mjs'); const { APPS } = await import('file:///' + E + '/web/webusers.mjs'); const { sleduj } = await import('file:///' + E + '/sdileny.mjs');
import { rmSync, readFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process';
const { run, sleep, tag, create, share, add, acc, newPara, open3, same, pt, conf, front } = L; const OUT = process.env.OUT;
const CO = (process.argv[2] || 'pad:1').split(',').map((x) => [x.split(':')[0], Number(x.split(':')[1] || 1)]); const RYCHLE = process.argv[3] === 'rychle';
const OTEVRENO = RYCHLE ? 15000 : 310000, CEKA = RYCHLE ? 30000 : 180000, SLEDUJ = RYCHLE ? 60000 : 240000; const s1 = (ms) => (ms / 1000).toFixed(1);
/** Are the note, the citation and the breakdown mark all on the middle „slovo“? */
const kde = (o) => {
  const i = o.t.search(/druhé slovo/i) + 6; const pred = (x) => o.t.slice(0, x).match(/(\S+)\s+$/)?.[1] ?? '?'; const d = (l) => (l?.length === 1 ? (/^slovo$/i.test(l[0][1]) ? `u „${pred(l[0][0])}“` : `mimo (${l[0][0]})`) : `${l?.length ?? 0}×`);
  const ok = i > 5 && [o.sn, o.cite, o.bd].every((l) => l?.length === 1 && l[0][0] === i && /^slovo$/i.test(l[0][1])); return { ok, text: ok ? 'všechny tři u „druhé“' : `poznámka ${d(o.sn)}, citace ${d(o.cite)}, rozpis ${d(o.bd)}` };
};
const VETY = ['Tahle věta přibyla na začátek odstavce. ', 'Ráno přišla zpráva, že se točí až zítra. ', 'Nikdo netušil, co se v domě dělo včera. ', 'Venku se setmělo a začalo hustě pršet. ', 'Kamera pomalu sjíždí ze střechy k řece. ', 'Dveře bouchly dřív, než mohla odpovědět. '];
/** The word a device that only has the stored places would choose: the nearest one. */
const nejblizsi = (o) => { const x = o.sn[0]?.[0] ?? 0; let b = -1; for (const m of o.t.matchAll(/slovo/gi)) if (b < 0 || Math.abs(m.index - x) < Math.abs(b - x)) b = m.index; return o.t.slice(0, b).match(/(\S+)\s+$/)?.[1] ?? '?'; };
await run(async ({ user, say }) => {
  const P = 'TG-' + tag(); let [A, B] = await Promise.all([user('A'), user('B')]); await Promise.all([A.login(), B.login()]); await front(A); await create(A, P); await zdroj(A);
  const n = CO.reduce((a, [c, k]) => a + (c === 'oba' ? 0 : k), 0); const O = []; for (let i = 0; i < n + 3; i++) { const id = await newPara(A, 'první slovo, druhé slovo, třetí slovo.'); await dej(A, id); O.push(id); } const spolecny = O.pop(); const VSE = [...O, spolecny];
  await share(A); await sleep(800); for (const k of ['B', 'C']) { await add(A, acc[k].email, 'Editor'); await sleep(500); } await A.click({ text: 'Hotovo' }, { wait: 500 });
  await open3(say, B, P); const tB = Date.now(); await panel(A); await panel(B); await same([A, B], 30000); let mB = await mys('B', B), mA = await mys('A', A);
  const cti = async (u, id) => { await u.ev(`document.querySelector('#script .el[data-id="${id}"]')?.scrollIntoView({block:'center'})`); await sleep(350); return mist(u, id); };
  const spatne = async (u, krome) => { const l = []; for (const id of VSE) { if (id === krome) continue; const k = kde(await cti(u, id)); if (!k.ok) l.push(k.text); } return l; };
  for (const u of [A, B]) { const l = await spatne(u); if (l.length) throw new Error('značky nesedí už na začátku u ' + u.name + ': ' + l.join(' ; ')); }
  const S = await sleduj(P, Object.fromEntries(['A', 'B', 'C'].map((k) => [acc[k].uid, k]))); const ulozeno = async (id) => { await S.tik(); return kde(S.misto(id)); }; for (const id of VSE) { const k = await ulozeno(id); if (!k.ok) throw new Error('uložená místa nesedí už na začátku: ' + k.text); }
  /** Who wrote the places of the paragraph into the shared project since `od`, and when after the app was killed. */
  const zapsal = (id, od, t2) => { const g = new Map(); for (const z of S.zapisy.filter((z) => z.odst === id && z.t >= od)) { const k = `${S.kdo(z.client)} ${s1(z.t - t2)} s`; g.set(k, [...(g.get(k) ?? []), `${z.co} ${z.z}→${z.na}`]); } return [...g].map(([k, v]) => `${k}: ${v.join(', ')}`).join(' ; ') || 'nikdo'; };
  say('příprava', `odstavců ${VSE.length}, v každém poznámka, citace a značka rozpisu; u obou oken i v databázi na prostředním „slovo“`);
  const naZacatek = async (u, m, id) => {
    const p = await u.ev(`(()=>{const p=document.querySelector('#script .el[data-id="${id}"]');p.scrollIntoView({block:'center'});const r=document.createRange();r.selectNodeContents(p);const q=r.getClientRects()[0];return {x:q.left+40,y:q.top+q.height/2}})()`); await sleep(200); await m.click(p); await m.key('home', 200);
    const k = await u.ev(`(()=>{const s=getSelection();const e=(s.anchorNode?.nodeType===3?s.anchorNode.parentElement:s.anchorNode)?.closest?.('.el');if(!e||!s.isCollapsed)return '?';const r=document.createRange();r.setStart(e,0);r.setEnd(s.anchorNode,s.anchorOffset);return e.dataset.id+':'+r.toString().length})()`); if (k !== id + ':0') throw new Error('kurzor není na začátku odstavce: ' + k);
  };
  // C on a device that has never had the project: the app's data of the one before are deleted
  const novy = async () => { for (const d of [process.env.LOCALAPPDATA, process.env.APPDATA]) rmSync(d + '/org.aidraft.app.test', { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); A = await user('A'); A.name = 'C'; await A.login(); mA = await mys('A', A); };
  const bVpredu = async () => { await B.focusEmu(false); await mB.front(); };
  /** The one in the first window writes at the start of the paragraph and the app is killed within a second of the last letter. */
  const pad = async (id, veta, ms) => {
    await A.focusEmu(false); await naZacatek(A, mA, id); const pid = readFileSync(`${process.env.RUNNER_TEMP}/okno-${APPS.A.w}.pid`, 'utf8').trim(); const ma = async () => (await pt(B, id)).toLowerCase().startsWith(veta.trim().toLowerCase());
    await A.ev(`window.__p=0;if(!window.__pp){window.__pp=1;document.addEventListener('input',()=>{window.__p=Date.now()},true)}`); const t0 = Date.now(); await mA.type(veta, ms); const t1 = (await A.ev('window.__p')) || Date.now(); let d = null; while (Date.now() - t1 < 700) { if (await ma()) { d = Date.now() - t1; break; } await sleep(20); }
    execFileSync('taskkill', ['/F', '/T', '/PID', pid], { stdio: 'ignore' }); const t2 = Date.now(); await sleep(2500); const b = await pt(B, id); let k = 0; while (k < veta.length && b[k]?.toLowerCase() === veta[k].toLowerCase()) k++; const u = await ulozeno(id), nej = nejblizsi(S.misto(id)); await bVpredu(); const o = kde(await cti(B, id));
    return { t0, t2, ok: k >= 20 && !/^druhé$/i.test(nej), proc: k < 20 ? 'text k B nedorazil' : 'místo stihl zapsat ještě pisatel', text: `psaní ${s1(t1 - t0)} s (${veta.length} znaků), ukončeno ${t2 - t1} ms po posledním písmenu, B má ${k === veta.length ? 'větu celou' : k + ' znaků'}${d === null ? '' : ` (za ${d} ms)`}; po pádu u B ${o.text}, v databázi ${u.text}, nejbližší stejné slovo je u „${nej}“`, zapsano: zapsal(id, t0, t2) };
  };
  const konflikty = async (i) => { const c = [(await conf(A)).length, (await conf(B)).length]; zapis('panel Konflikty', i, !c[0] && !c[1], `${A.name}: ${c[0]}, B: ${c[1]}`); await panel(A); await panel(B); };
  let v = 0, kf = 0; const poc = {};
  for (const [co, k] of CO) {
    if (co !== 'oba') { const zb = OTEVRENO - (Date.now() - tB); if (zb > 0) { await bVpredu(); say('B má projekt otevřený', `čeká se ještě ${s1(zb)} s`); await sleep(zb); } }
    for (let i = 1; i <= k; i++) {
      poc[co] = (poc[co] ?? 0) + 1;
      if (co === 'oba') { // both write at once into the same paragraph, before the marks and after them
        const id = spolecny, j = poc.oba % 3; await A.focusEmu(false); await B.focusEmu(true); await naZacatek(A, mA, id); const t = await pt(B, id); const at = j === 0 ? 1e6 : t.search(/druhé slovo/i); await L.sel(B, id, at, at); await mA.front(); const w = (q, c) => Array.from({ length: q }, (_, x) => c[(x + poc.oba) % c.length]).join('');
        const a = w(18, 'abcdfgh') + ' ', b = w(18, 'mnprtuz') + ' '; const jeB = (async () => { for (const c of b) { await B.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c }); await B.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }); await sleep(150); } })(); await mA.type(a, 140); await jeB; await same([A, B], 30000); await sleep(RYCHLE ? 2500 : 6000);
        const [x, y] = [await cti(A, id), await cti(B, id)]; const [kx, ky, u] = [kde(x), kde(y), await ulozeno(id)]; const cele = x.t === y.t && x.t.toLowerCase().includes(a.trim()) && x.t.toLowerCase().includes(b.trim()); zapis(`${A.name} a B píšou zároveň do téhož odstavce (B ${j === 0 ? 'na konec' : 'před označené slovo'})`, poc.oba, kx.ok && ky.ok && u.ok && cele, `${A.name}: ${kx.text}; B: ${ky.text}; v databázi: ${u.text}; text ${cele ? 'u obou stejný a celý' : `„${x.t}“ / „${y.t}“`}`); continue;
      }
      const delsi = co === 'pad' && poc.pad % 2 === 0; const id = O.shift(); if (!id) { zapis('odstavce', i, null, 'došly, zbytek kol se nedělal'); break; } const veta = delsi ? VETY[v++ % VETY.length] + VETY[v++ % VETY.length] : VETY[v++ % VETY.length]; const kdo = A.name; const r = await pad(id, veta, delsi ? 115 : 42); say(`${co} ${poc[co]}, píše ${kdo}`, `${r.text}; místa od začátku psaní zapsal: ${r.zapsano}`, 1500); const K = `píše ${kdo}${delsi ? ' déle než 10 s' : ''}, aplikace ukončena po posledním písmenu`;
      if (!r.ok) { zapis(K, poc[co], null, `${r.proc}, krok se opakuje v dalším odstavci`); await novy(); await open3(say, A, P); await panel(A); i--; continue; }
      if (co === 'pad') {
        const zb = CEKA - 25000 - (Date.now() - r.t2); if (zb > 0) await sleep(zb); await novy(); await bVpredu(); const z2 = CEKA - (Date.now() - r.t2); if (z2 > 0) await sleep(z2); const u = await ulozeno(id), zap = zapsal(id, r.t2, r.t2), b0 = kde(await cti(B, id)); const po = Date.now() - r.t2; await open3(say, A, P); await panel(A); const a = kde(await cti(A, id)); if (poc.pad === 1 || !a.ok) await A.shot(OUT + `/pad-${poc.pad}.png`); await sleep(7000); const a2 = kde(await cti(A, id)), b = kde(await cti(B, id)), u2 = await ulozeno(id); const jine = await spatne(A, id);
        zapis(K + ', C otevře projekt za 3 minuty', poc.pad, a.ok && a2.ok && b0.ok && b.ok, `C: ${a.text}${a2.text !== a.text ? ', po 7 s ' + a2.text : ''}; B: před tím ${b0.text}, potom ${b.text}; ostatní odstavce u C ${jine.length ? 'NE: ' + jine.join(' ; ') : 'v pořádku'}; otevřeno ${s1(po)} s po pádu`); zapis('uložené místo, než C projekt otevře', poc.pad, u.ok, `${u.text}; zapsal ${zap}; později ${u2.text}`);
      }
      if (co === 'brzy') {
        await novy(); await bVpredu(); const po = Date.now() - r.t2; await open3(say, A, P); await panel(A); const casy = []; let a, b, u; const krok = async () => { a = kde(await mist(A, id)); b = kde(await mist(B, id)); u = await ulozeno(id); const x = `C ${a.text}; B ${b.text}; v databázi ${u.text}`; if (casy.at(-1)?.[1] !== x) casy.push([s1(Date.now() - r.t2), x]); }; await krok(); await A.shot(OUT + `/brzy-${poc.brzy}.png`); await bVpredu();
        while (Date.now() - r.t2 < SLEDUJ) { await krok(); if (a.ok && b.ok && u.ok && casy.length > 1) break; await sleep(1000); } await A.shot(OUT + `/brzy-${poc.brzy}-konec.png`);
        zapis(`píše ${kdo}, C otevře projekt hned po pádu`, poc.brzy, a.ok && b.ok && u.ok, `otevírá ${s1(po)} s po pádu; ${casy.map(([t, x]) => `[${t} s] ${x}`).join(' → ')}; sledováno ${s1(Date.now() - r.t2)} s; zapsal ${zapsal(id, r.t2, r.t2)}`);
      }
      if (i === k) await konflikty(++kf);
    }
  }
  if (CO.at(-1)[0] === 'oba') await konflikty(++kf); await S.konec(); await A.shot(OUT + '/A.png'); await B.shot(OUT + '/B.png'); konecMysi();
}, 1300000);
