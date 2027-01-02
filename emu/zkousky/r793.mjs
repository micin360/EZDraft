// #793 step 8: a paragraph with an older revision's colour split and joined in a shared project; the colleague sees the
// same colours and asterisks, no conflict record. node r793.mjs [tries]
const E = process.env.EMU; const { run, sleep, tag, setupN, newPara, same, until, sel, cmd, conf, open3 } = await import('file:///' + E + '/vic/l.mjs');
const { mys, konecMysi } = await import('file:///' + E + '/mys.mjs'); const { zapis } = await import('file:///' + E + '/zapis.mjs'); const OUT = process.env.OUT; const N = Number(process.argv[2] || 3);
/** every paragraph: text, coloured parts [start, text, which revision], asterisks at its first line */
const stav = (u) => u.ev(`(()=>{const c=(s)=>s.replace(/[\\u200b\\ufeff]/g,'');const css=[...document.querySelectorAll('style')].map(s=>s.textContent).join(' ');const poradi=[...new Set([...css.matchAll(/highlight\\((rev-[\\w-]+)\\)/g)].map(m=>m[1]))];const hv=[...document.querySelectorAll('.rev-star')].map(s=>[s.getBoundingClientRect().top,s.title]);
return [...document.querySelectorAll('#script .el')].map(p=>{const m=[];for(const [n,h] of CSS.highlights){if(!n.startsWith('rev-'))continue;for(const r of h){if(!p.contains(r.startContainer))continue;const q=document.createRange();q.setStart(p,0);q.setEnd(r.startContainer,r.startOffset);m.push([c(q.toString()).length,c(r.toString()),poradi.indexOf(n)+1])}}m.sort((a,b)=>a[0]-b[0]);const g=document.createRange();g.selectNodeContents(p);const f=[...g.getClientRects()][0]||p.getBoundingClientRect();return {id:p.dataset.id,t:c(p.textContent),m,s:hv.filter(x=>Math.abs(x[0]-f.top)<8).map(x=>x[1])}})})()`);
const J = (x) => JSON.stringify(x); const uk = (l, ids) => l.filter((p) => ids.includes(p.id)).map((p) => `„${p.t}“ barva ${p.m.map((m) => `${m[2]}: „${m[1]}“`).join(', ') || 'žádná'}, hvězdička ${p.s.join(' + ') || 'žádná'}`).join(' ⏎ ');
const Z = 'První věta beze změny. Druhá věta je starší změna. Třetí věta beze změny.'; const ST = 'Druhá věta je starší změna.'; const od = Z.indexOf(ST), stred = od + 'Druhá věta '.length;
await run(async ({ user, say }) => {
  const P = 'TG-' + tag(); const us = await setupN(say, user, P, ['A', 'B']); const [A, B] = us; const M = { A: await mys('A', A), B: await mys('B', B) };
  const dialog = async (key) => { await cmd(A, 'Revizní režim…'); await until(() => A.ev(`!!document.querySelector('dialog[open] [data-key=lock]')`), 5000); await A.click({ css: `dialog[open] [data-key=${key}]` }, { wait: 500 }); const s = await A.ev(`[document.querySelector('dialog[open] [data-key=active]').checked, [...document.querySelectorAll('dialog[open] .rev-item')].length]`); await A.key('Escape', { wait: 400 }); return s; };
  // One paragraph per try, its middle marked by the first revision; then the first one is locked and the next begins.
  const ids = []; const kolik = 2 * (N + 1); for (let i = 0; i < kolik; i++) { const id = await newPara(A, Z); await sel(A, id, od, od + ST.length); await cmd(A, 'Označit jako revidované'); await sleep(300); ids.push(id); }
  let d = await dialog('lock'); if (!d[0]) throw new Error('režim revizí se nezapnul'); await same(us, 30000); let k = 0;
  for (const rezim of ['vypnutý', 'zapnutý']) {
    if (rezim === 'vypnutý') { d = await dialog('active'); if (d[0]) throw new Error('režim revizí se nevypnul'); } else { d = await dialog('active'); if (!d[0]) throw new Error('režim revizí se nezapnul'); }
    await same(us, 20000);
    for (let i = 1; i <= N + 1; i++) {
      const kdo = i <= N ? 'A' : 'B'; const X = kdo === 'A' ? A : B; const id = ids[k++]; const m = M[kdo]; const K = `režim revizí ${rezim}, Enter dělá ${kdo}`;
      const z0 = await stav(A); const p0 = z0.find((p) => p.id === id); if (J(p0.m) !== J([[od, ST, 1]])) { zapis(K, i, null, 'základ nesedí: ' + uk(z0, [id])); }
      const stejne = async () => { const s = await until(async () => J(await stav(A)) === J(await stav(B)), 12000); return s; };
      const t0 = await stejne(); if (!t0) zapis(K, i, false, `už před Enterem se okna liší: A ${uk(await stav(A), [id])} / B ${uk(await stav(B), [id])}`);
      // Enter in the middle of the coloured part, the real keyboard
      await X.focusEmu(false); await m.front(); await sel(X, id, stred, stred); await m.key('enter', 500); const t1 = await stejne(); const s1 = await stav(A); const i1 = s1.findIndex((p) => p.id === id); const dva = [s1[i1], s1[i1 + 1]];
      const barva = dva.map((p) => p.m.filter((x) => x[2] === 1).map((x) => x[1]).join('')); const okB = barva[0].trim() === 'Druhá věta' && barva[1].trim() === 'je starší změna.' && dva.every((p) => p.m.every((x) => x[2] === 1));
      const okH = rezim === 'vypnutý' ? dva.every((p) => p.s.length === 1 && p.s[0] === p0.s[0]) : dva[0].s.length === 1 && dva[0].s[0] !== p0.s[0] && dva[1].s.length === 1 && dva[1].s[0] === p0.s[0];
      zapis(K + ', barvy po Enteru', i, okB && okH, uk(s1, dva.map((p) => p.id))); zapis(K + ', druhé okno vidí totéž', i, !!t1, t1 ? `za ${t1} s` : `A ${uk(s1, dva.map((p) => p.id))} / B ${uk(await stav(B), dva.map((p) => p.id))}`);
      // Ctrl+Z and Ctrl+Y put the marks back exactly
      await m.key('ctrl+z', 500); const z = await stejne(); const s2 = await stav(A); zapis(K + ', Zpět', i, !!z && J(s2) === J(z0), J(s2) === J(z0) ? 'přesně jako na začátku v obou oknech' : uk(s2, dva.map((p) => p.id)));
      await m.key('ctrl+y', 500); const y = await stejne(); const s3 = await stav(A); zapis(K + ', Znovu', i, !!y && J(s3.map((p) => [p.t, p.m, p.s])) === J(s1.map((p) => [p.t, p.m, p.s])), uk(s3, dva.map((p) => p.id)).slice(0, 300));
      // Backspace at the start of the second one joins them
      const j = s3.findIndex((p) => p.id === id); await sel(X, s3[j + 1].id, 0, 0); await m.key('backspace', 500); const b = await stejne(); const s4 = await stav(A); const p4 = s4.find((p) => p.id === id); const okS = p4.t === Z && J(p4.m) === J(p0.m) && J(p4.s) === J(p0.s);
      zapis(K + ', spojení zpátky Backspacem', i, !!b && okS, uk(s4, [id])); if (i === 1) await m.shot(OUT + `/plocha-${rezim === 'vypnutý' ? 'vyp' : 'zap'}.png`); await X.focusEmu(true);
    }
    // two separate paragraphs joined: both keep their colours, the asterisk of the current revision only in the revision mode
    for (const kdo of ['A', 'B']) { const X = kdo === 'A' ? A : B, m = M[kdo]; const K = `režim revizí ${rezim}, dva různé odstavce spojí ${kdo}`; const z0 = await stav(A); const i = z0.findIndex((p, q) => p.t === Z && z0[q + 1]?.t === Z && p.m.length === 1 && z0[q + 1].m.length === 1); if (i < 0) { zapis(K, 1, null, 'nejsou dva stejné odstavce pod sebou'); continue; }
      await X.focusEmu(false); await m.front(); await sel(X, z0[i + 1].id, 0, 0); await m.key('backspace', 500); const st = await until(async () => J(await stav(A)) === J(await stav(B)), 12000); const s = (await stav(A)).find((p) => p.id === z0[i].id); const ok = !!s && s.t === Z + Z && J(s.m) === J([[od, ST, 1], [Z.length + od, ST, 1]]) && s.s.length === 1 && (rezim === 'vypnutý') === (s.s[0] === z0[i].s[0]);
      zapis(K, 1, !!st && ok, s ? uk([s], [s.id]) : 'odstavec není'); await m.key('ctrl+z', 500); const zp = await until(async () => J(await stav(A)) === J(await stav(B)), 12000); zapis(K + ', Zpět', 1, !!zp && J(await stav(A)) === J(z0), J(await stav(A)) === J(z0) ? 'přesně jako předtím v obou oknech' : uk(await stav(A), [z0[i].id, z0[i + 1].id])); await X.focusEmu(true); }
  }
  const c = [(await conf(A)).length, (await conf(B)).length]; zapis('panel Konflikty', 1, !c[0] && !c[1], `záznamů A ${c[0]}, B ${c[1]}`);
  const pred = J((await stav(A)).map((p) => [p.t, p.m, p.s])); for (const u of us) await open3(say, u, P); await sleep(1500); const po = [await stav(A), await stav(B)].map((l) => J(l.map((p) => [p.t, p.m, p.s]))); zapis('nové otevření projektu v obou oknech', 1, po.every((x) => x === pred), po.map((x) => (x === pred ? 'stejné barvy i hvězdičky' : 'jiné')).join(' / '));
  await A.shot(OUT + '/A.png'); await B.shot(OUT + '/B.png'); konecMysi();
}, 420000);
