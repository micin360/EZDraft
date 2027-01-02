// Spusteni, cekani a konec zkusebni aplikace na pocitaci GitHubu.
//   node app.mjs start a|b [soubor]   spusti aplikaci a pocka, az je stranka nactena (vypise ms)
//   node app.mjs konec a|b [ms]       pocka, az proces skonci: "konec za <ms> ms" (0), nebo "bezi" (1)
//   node app.mjs zabij a|b            nasilne ukonceni (jako Spravce uloh)
//   node app.mjs bezi a|b             "bezi" (0) / "nebezi" (1)
//   node app.mjs js a|b [stitek] <vyraz>   hodnota vyrazu ve strance (JSON); stitek okna = main, w-1, …
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const [cmd, who, ...rest] = process.argv.slice(2);
if (!cmd || !['a', 'b'].includes(who)) { console.error('app.mjs start|konec|zabij|bezi|js a|b …'); process.exit(2); }
const say = (s) => { console.log(s); try { if (process.env.OUT) appendFileSync(join(process.env.OUT, 'kroky.log'), `= ${new Date().toISOString().slice(11, 23)} ${cmd} ${who}: ${s}\n`); } catch {} };
const EXE = who === 'a' ? process.env.EXE_A : process.env.EXE_B;
const PORT = who === 'a' ? 9333 : 9334;
const pidFile = join(process.env.RUNNER_TEMP || tmpdir(), `okno-${who}.pid`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const pid = () => { try { return Number(readFileSync(pidFile, 'utf8')); } catch { return 0; } };
async function pages() { return (await (await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(2000) })).json()).filter((t) => t.type === 'page'); }
function evaluate(t, expression, ms = 8000) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const end = (f, v) => { clearTimeout(timer); try { ws.close(); } catch {} f(v); };
    const timer = setTimeout(() => end(rej, new Error('stranka neodpovida')), ms);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id !== 1) return; const r = d.result; if (r?.exceptionDetails) end(rej, new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400))); else end(res, r?.result?.value); };
    ws.onerror = () => end(rej, new Error('CDP'));
  });
}
const LABEL = 'window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null';
if (cmd === 'start') {
  if (!EXE) { console.log('chybi sestaveni ' + who); process.exit(2); }
  const t0 = Date.now();
  const p = spawn(EXE, rest[0] ? [rest[0]] : [], { detached: true, stdio: 'ignore', cwd: process.env.USERPROFILE });
  p.unref();
  const old = pid();
  if (!(old && alive(old))) writeFileSync(pidFile, String(p.pid)); // druha instance se hned preda te prvni
  const until = t0 + 60000;
  for (;;) {
    try {
      const list = await pages();
      const s = list.length ? await evaluate(list[0], "document.readyState === 'complete' && !document.getElementById('start-cover') && document.querySelectorAll('button').length > 5 ? document.title : ''") : '';
      if (s) { say(`nacteno za ${Date.now() - t0} ms, titulek "${s}", oken ${list.length}`); process.exit(0); }
    } catch {}
    if (Date.now() > until) { say('nenacteno do 60 s'); process.exit(1); }
    await sleep(100);
  }
}
if (cmd === 'bezi') { const b = alive(pid()); console.log(b ? 'bezi' : 'nebezi'); process.exit(b ? 0 : 1); }
if (cmd === 'konec') {
  const t0 = Date.now(), max = Number(rest[0] || 15000);
  while (alive(pid())) { if (Date.now() - t0 > max) { say('bezi'); process.exit(1); } await sleep(15); }
  say(`konec za ${Date.now() - t0} ms`); process.exit(0);
}
if (cmd === 'zabij') { if (pid()) try { execFileSync('taskkill', ['/F', '/T', '/PID', String(pid())], { stdio: 'ignore' }); } catch {} for (let i = 0; i < 200 && alive(pid()); i++) await sleep(25); say(alive(pid()) ? 'bezi' : 'ukonceno'); process.exit(0); }
if (cmd === 'js') {
  const label = rest.length > 1 ? rest.shift() : '';
  const list = await pages();
  let t = list[0];
  if (label) { t = null; for (const x of list) if ((await evaluate(x, LABEL).catch(() => null)) === label) { t = x; break; } }
  if (!t) { console.log('okno nenalezeno'); process.exit(1); }
  try { console.log(JSON.stringify(await evaluate(t, rest[0], 30000))); process.exit(0); } catch (e) { console.log('chyba: ' + e.message); process.exit(1); }
}
