// After a start with the last project: does the title bar of the window (the taskbar, Alt+Tab) have its name? node titulek.mjs [times]
const E = process.env.EMU; const L = await import('file:///' + E + '/vic/l.mjs'); const { app } = await import('file:///' + E + '/web/webusers.mjs'); const { run, sleep, tag, create, sel, pt, stat, until } = L; const { mys, konecMysi } = await import('file:///' + E + '/mys.mjs'); const { zapis } = await import('file:///' + E + '/zapis.mjs'); const OUT = process.env.OUT; const N = Number(process.argv[2] || 6);
await run(async ({ user, say }) => {
  let A = await user('A'); await A.login(); const P = 'TG-' + tag(); await create(A, P); await sleep(1500); let m = await mys('A', A); const zahlavi = async () => (await m.windows()).filter((x) => /Tauri/.test(x)).join(', ').replace(/\[Tauri Window\] /g, '');
  say('založený', await zahlavi() + ' | ' + (await A.ev('document.title')) + ' | ' + (await stat(A)));
  for (let i = 1; i <= N; i++) {
    await A.focusEmu(false); await m.front(); await m.key('alt+f4', 1200); for (let q = 0; q < 4; q++) { const d = await m.dialogs().catch(() => []); if (!d.length) break; say('otázka', d[0].text + ' [' + d[0].buttons.map((x) => x.name).join(', ') + ']'); await m.answer(d[0], /zavřít|ano|ok/i); await sleep(800); } const k = app('konec', 'a', '20000'); if (!/^konec/.test(k)) { zapis('zavření', i, null, k); return; } await sleep(1200);
    A = await user('A'); m = await mys('A', A); await sleep(3500); const [w, d, n] = [await zahlavi(), await A.ev('document.title'), await A.ev("document.querySelector('#doc-name')?.textContent||''")]; zapis('jméno v záhlaví okna po novém spuštění', i, w === d, `okno „${w}“, stránka „${d}“, projekt „${n}“`); if (i === 1 || w !== d) await m.shot(OUT + `/titulek-${i}.png`);
  }
  konecMysi();
}, 300000);
