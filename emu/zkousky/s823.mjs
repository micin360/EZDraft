// #823: a selected text stays selected while the colleague types elsewhere. node s823.mjs [times] [parts without accents:
// mysi | shift | akce (cut, copy, bold, writing over) | kurzor (the caret and scrolling)]
const E = process.env.EMU; const { run, sleep, tag, setupN, newPara, same, until, pt, sel } = await import('file:///' + E + '/vic/l.mjs');
const { mys, konecMysi } = await import('file:///' + E + '/mys.mjs'); const { zapis } = await import('file:///' + E + '/zapis.mjs'); const OUT = process.env.OUT;
const N = Number(process.argv[2] || 3); const CO = (process.argv[3] || '').split(',').filter(Boolean);
const P = (id) => `document.querySelector('#script .el[data-id="${id}"]')`;
/** middle of the gap before character o of the paragraph, in the page's CSS pixels */
const bod = (u, id, o, scroll = true) => u.ev(`(()=>{const p=${P(id)};${scroll ? "p.scrollIntoView({block:'center'});" : ''}const w=document.createTreeWalker(p,4);let n,k=${o};while(n=w.nextNode()){if(k<=n.length){const r=document.createRange();r.setStart(n,k);r.setEnd(n,k);const q=r.getBoundingClientRect();return {x:q.left+1,y:q.top+q.height/2}}k-=n.length}return null})()`);
const stav = (u) => u.ev(`(()=>{const s=getSelection();const a=document.activeElement;return {t:s.toString().replace(/[\\u200b\\ufeff]/g,'').replace(/\\s+/g,' ').trim(),zpet:s.rangeCount&&!s.isCollapsed?(()=>{const r=document.createRange();r.setStart(s.anchorNode,s.anchorOffset);r.setEnd(s.focusNode,s.focusOffset);return r.collapsed})():null,fok:document.hasFocus()}})()`);
const VZOR = `(()=>{window.__s=[];clearInterval(window.__i);window.__i=setInterval(()=>{const n=getSelection().toString().length;const l=window.__s.at(-1);if(!l||l[1]!==n)window.__s.push([Math.round(performance.now()),n])},10);return performance.now()})()`;
const pise = async (u, id, o, text, gap = 110) => { await sel(u, id, o, o); for (const c of text) { await u.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c }); await u.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }); await sleep(gap); } };
await run(async ({ user, say }) => {
  const [A, B] = await setupN(say, user, 'TG-' + tag(), ['A', 'B']); const Z = 'První slovo, druhé slovo, třetí slovo.';
  const id = await newPara(A, Z); const id2 = await newPara(A, 'Druhý odstavec pod ním.'); const jinde = await newPara(A, 'Sem píše kolega.'); await same([A, B], 30000);
  // newPara puts each new paragraph after the first action line, so the order on the page is: jinde, id2, id
  await A.focusEmu(false); const m = await mys('A', A); await m.front();
  const ZPUSOB = {
    'myší': async () => { await m.drag(await bod(A, id, 13), await bod(A, id, 25)); return 'druhé slovo,'; },
    'Shift+šipka doprava': async () => { await m.click(await bod(A, id, 13)); await m.hold('shift', 'right', 12); return 'druhé slovo,'; },
    'Shift+šipka doleva': async () => { await m.click(await bod(A, id, 25)); await m.hold('shift', 'left', 12); return 'druhé slovo,'; },
    'myší přes dva odstavce': async () => { await bod(A, id2, 6); await sleep(150); await m.drag(await bod(A, id2, 6, false), await bod(A, id, 11, false)); return 'odstavec pod ním. První slovo'; },
  };
  const KDE = { 'nikde (kontrola)': async () => sleep(1500), 'jinde': async () => pise(B, jinde, 1e6, ' ahoj kolego'), 'před výběrem v témže odstavci': async () => pise(B, id, 0, 'Nejdřív '), 'na řádku nad výběrem': async () => pise(B, id2, 0, 'Vysoko ') };
  for (const [z, f] of Object.entries(ZPUSOB)) for (const [k, g] of Object.entries(KDE)) {
    if (CO.length && !CO.some((x) => (z + ' / ' + k).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(x))) continue; if (z.includes('dva') && k !== 'jinde' && !k.startsWith('nikde')) continue;
    for (let i = 1; i <= (k === 'jinde' ? N : k.startsWith('nikde') ? 1 : 2); i++) {
      let co = await f(); await sleep(250); let s0 = await stav(A); for (let q = 0; q < 2 && s0.t !== co; q++) { await m.key('esc'); await sleep(700); co = await f(); await sleep(250); s0 = await stav(A); } if (s0.t !== co) { zapis(`označení ${z}`, i, null, `nejde označit: „${s0.t}“ místo „${co}“`); await m.shot(OUT + '/neoznaceno.png'); continue; }
      await A.ev(VZOR); const t0 = Date.now(); await g(); const s1 = await stav(A); await sleep(1200); const s2 = await stav(A); const zm = await A.ev('window.__s'); const d = (await pt(A, k === 'jinde' ? jinde : id)).length;
      const ok = s1.t === co && s2.t === co && s2.zpet === s0.zpet;
      zapis(`${z}, kolega píše ${k}`, i, ok, ok ? `označené zůstalo „${s2.t}“, směr stejný` : `bylo „${co}“, po psaní „${s1.t}“, za 1,2 s „${s2.t}“; délka výběru v čase ${zm.map((x) => x[1]).join('→')}${zm[1] ? `, první změna za ${zm[1][0] - zm[0][0]} ms` : ''}`);
      if (!ok && i === 1) await m.shot(OUT + `/zmizelo-${z.replace(/\W+/g, '')}.png`);
      // the text is put back for the next try
      await m.key('esc'); if (k !== 'jinde' && !k.startsWith('nikde')) { const t = await pt(A, k === 'na řádku nad výběrem' ? id2 : id); const p = t.match(/^(Nejdřív |Vysoko )+/); if (p) { await sel(B, k === 'na řádku nad výběrem' ? id2 : id, 0, p[0].length); await B.key('Delete', { wait: 400 }); } await same([A, B], 15000); }
    }
  }
  // What works with the selection after the colleague's typing: cut, copy, bold, writing over it (the real keyboard)
  const vrat = async () => { for (let q = 0; q < 8 && (await pt(A, id)) !== Z; q++) await m.key('ctrl+z', 350); };
  const tucne = () => A.ev(`[...${P(id)}.querySelectorAll('.fm-b')].map(e=>e.textContent).join('')`);
  const AKCE = {
    'Ctrl+X': async () => { await m.key('ctrl+x', 500); const t = await pt(A, id); return [t === 'První slovo,  třetí slovo.' || t === 'První slovo, třetí slovo.', t]; },
    'psaní přes výběr': async () => { await m.type('nové'); await sleep(400); const t = await pt(A, id); return [t === 'První slovo, nové třetí slovo.', t]; },
    'Ctrl+B': async () => { await m.key('ctrl+b', 500); const t = await tucne(); const r = [t === 'druhé slovo,', 'tučné „' + t + '“']; await m.key('ctrl+z', 400); return r; },
    'Ctrl+C': async () => { await m.key('ctrl+c', 400); await m.click(await bod(A, id2, (await pt(A, id2)).length)); await m.key('end', 150); await m.key('ctrl+v', 600); const t = await pt(A, id2); const r = [t.includes('druhé slovo,'), 'vloženo jinde: ' + t]; await m.key('ctrl+z', 500); return r; },
  };
  if (!CO.length || CO.includes('akce')) for (const [n, f] of Object.entries(AKCE)) for (let i = 1; i <= N; i++) { await vrat(); await same([A, B], 15000); for (let q = 0; q < 3; q++) { await m.key('esc'); await sleep(500); await m.drag(await bod(A, id, 13), await bod(A, id, 25)); await sleep(200); if ((await stav(A)).t === 'druhé slovo,') break; } await pise(B, jinde, 1e6, ' znovu'); await sleep(300); const [ok, t] = await f(); zapis(n + ' po psaní kolegy', i, ok, `„${t}“`); }
  // The caret alone and the scrolled place stay as they were; what is typed next is where the caret was
  if (!CO.length || CO.includes('kurzor')) { await vrat(); const misto = () => A.ev(`(()=>{const s=getSelection();const r=document.createRange();const p=${P(id)};r.setStart(p,0);r.setEnd(s.anchorNode,s.anchorOffset);const q=s.getRangeAt(0).getBoundingClientRect();let e=p.parentElement;while(e&&!(e.scrollHeight>e.clientHeight+4&&/auto|scroll/.test(getComputedStyle(e).overflowY)))e=e.parentElement;return {o:p.contains(s.anchorNode)?r.toString().replace(/[\\u200b\\ufeff]/g,'').length:-1,y:Math.round(q.top),s:e?Math.round(e.scrollTop):null}})()`);
    for (const [k, g, d] of [['jinde', async () => pise(B, jinde, 1e6, ' ahoj'), 0], ['před kurzorem v témže odstavci', async () => pise(B, id, 0, 'Nejdřív '), 8]]) for (let i = 1; i <= 2; i++) { await same([A, B], 15000); const t0 = await pt(A, id); const o = t0.indexOf('druhé slovo'); await m.click(await bod(A, id, o)); await sleep(300); const a0 = await misto(); await g(); await sleep(1200); const a1 = await misto(); await m.type('Q'); await sleep(300); const t = await pt(A, id); const ok = a1.o === a0.o + d && a1.y === a0.y && a1.s === a0.s && t.includes('slovo, Qdruhé slovo'); zapis(`jen kurzor, kolega píše ${k}`, i, ok, `kurzor ${a0.o} → ${a1.o}, výška ${a0.y} → ${a1.y}, rolování ${a0.s} → ${a1.s}, „${t}“`); await m.key('backspace', 300); }
  }
  konecMysi();
}, 420000);
