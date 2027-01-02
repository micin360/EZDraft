// Two accounts in two app windows against the local database: sign-in, shared project, writing both ways, a kept selection (#823).
const E = process.env.EMU; const { run, sleep, tag, setupN, newPara, same, until, pt, stat, sel } = await import('file:///' + E + '/vic/l.mjs');
const { mys, konecMysi } = await import('file:///' + E + '/mys.mjs'); const { zapis } = await import('file:///' + E + '/zapis.mjs'); const OUT = process.env.OUT;
await run(async ({ say, user }) => {
  const P = 'TG-' + tag(); const [A, B] = await setupN(say, user, P, ['A', 'B']); say('otevřeno', (await stat(A)) + ' // ' + (await stat(B)));
  const a = await newPara(A, 'Odstavec kolegyně Anny, první věta. Druhá věta.'); const b = await newPara(A, 'Odstavec kolegy Borise.'); zapis('sdílený projekt', 1, await same([A, B], 30000), 'oba mají stejný text');
  const mA = await mys('A', A); await mA.shot(OUT + '/plocha.png');
  for (let i = 1; i <= 3; i++) {
    const w = ' slovo' + tag(); await sel(A, a, 1e6, -1); await mA.key('end'); await mA.type(w); const s = await until(async () => (await pt(B, a)).toLowerCase().includes(w.trim()), 15000); zapis('A píše klávesnicí, B vidí', i, !!s, `za ${s} s`);
    const v = ' word' + tag(); await sel(B, b, 1e6, -1); await B.type(v, 40); const r = await until(async () => (await pt(A, b)).toLowerCase().includes(v.trim()), 15000); zapis('B píše, A vidí', i, !!r, `za ${r} s`);
  }
  await A.shot(OUT + '/A.png'); await B.shot(OUT + '/B.png'); konecMysi();
}, 240000);
