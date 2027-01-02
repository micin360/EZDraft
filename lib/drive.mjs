// Davkove ovladani zkusebni aplikace: vic kroku v jednom spusteni. Akce (klik, psani, zkratky) jdou skutecnou
// mysi a klavesnici pres input-server.ps1 (SendInput), stav stranky se cte pres CDP (jen pozorovani a hledani
// pozic). Pouziti:
//   node drive.mjs [--port 9333] [--proc AIDraft-Test] [--target <cast titulku>] [--file kroky.txt] [--keep-going]
// Kroky (jeden na radek, # = komentar; bez --file se ctou ze stdin):
//   click|dblclick|rclick|hover <kde>      kde: css selektor | css=<sel> | text=<presny popisek> | text~=<cast>
//                                               | xy=<cssX>,<cssY> | screen=<x>,<y>; pripona " @@2" = druhy nalez
//   type <text>           psani (\n = Enter, \t = Tab); text v uvozovkach zachova mezery na krajich
//   key <zkratka>         napr. ctrl+shift+h, enter, esc, alt+8, f8, shift+f10, menu
//   wheel <kde> <kroky>   kolecko (zaporne = dolu)
//   drag <kde> -> <kde>
//   wait <ms> | waitfor <kde> [ms] | waitgone <kde> [ms]
//   eval <js> | evalfile <soubor> | text <kde> [max] | ls [filtr] | active | title
//   shot <png> (obsah okna pres CDP) | desk <png> (cela plocha)
//   wins (okna aplikace vcetne nativnich dialogu) | uia [cast titulku] | nclick <nazev prvku> | target <cast titulku>
// Krok s "?" na zacatku smi selhat. Pred kazdou akci se overuje, ze bod nebo aktivni okno patri aplikaci.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : def;
};
const PORT = opt('port', '9333');
const PROC = opt('proc', 'AIDraft-Test');
const KEEP = argv.includes('--keep-going');
const K = Number(process.env.OKNO_SCALE || 1); // meritko stranky (--force-device-scale-factor): CSS body -> body obrazovky
let targetLike = opt('target', '');
let labelWanted = opt('label', ''); // stitek okna Tauri (main, w-1, w-2 ...); ma prednost pred --target
const stepsText = opt('file', null) ? readFileSync(opt('file', null), 'utf8') : readFileSync(0, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cut = (s, n) => (s.length > n ? s.slice(0, n) + ` …(+${s.length - n})` : s);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// ---- vstupni server (PowerShell) ----
const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'input-server.ps1')], { stdio: ['pipe', 'pipe', 'pipe'] });
let psErr = '';
ps.stderr.on('data', (d) => (psErr += d));
const lines = createInterface({ input: ps.stdout });
const queue = [];
const waiters = [];
lines.on('line', (l) => {
  if (!l.trim()) return;
  const w = waiters.shift();
  if (w) w(l);
  else queue.push(l);
});
const nextLine = () => new Promise((res) => (queue.length ? res(queue.shift()) : waiters.push(res)));
const input = async (cmd) => {
  ps.stdin.write(JSON.stringify(cmd) + '\n');
  const l = await Promise.race([nextLine(), sleep(60000).then(() => null)]);
  if (l === null) throw new Error('input server timeout: ' + psErr.slice(0, 300));
  let r;
  try {
    r = JSON.parse(l);
  } catch {
    throw new Error('input server said: ' + l.slice(0, 300));
  }
  if (!r.ok) throw new Error(r.error || 'input op failed: ' + cmd.op);
  return r;
};

// ---- CDP ----
let ws = null;
let msgId = 0;
const pending = new Map();
let pageTitle = '';
async function openSocket(t) {
  if (ws) ws.close();
  pageTitle = t.title;
  ws = new WebSocket(t.webSocketDebuggerUrl);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message));
    else p.res(m.result);
  };
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP websocket error'));
  });
}
const LABEL = 'window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null';
async function connect() {
  const targets = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((t) => t.type === 'page');
  if (labelWanted) {
    const seen = [];
    for (const t of targets) {
      await openSocket(t);
      const l = await ev(LABEL).catch(() => null);
      seen.push(l);
      if (l === labelWanted) return targets.map((x) => x.title);
    }
    throw new Error(`no window with label ${labelWanted} (labels: ${seen.join(', ')})`);
  }
  const t = targetLike ? targets.find((x) => x.title.includes(targetLike)) : targets[0];
  if (!t) throw new Error(`no page target${targetLike ? ' with title ~ ' + targetLike : ''} (targets: ${targets.map((x) => x.title).join(' | ')})`);
  await openSocket(t);
  return targets.map((x) => x.title);
}
const cdp = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++msgId;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => pending.has(i) && (pending.delete(i), rej(new Error('CDP timeout ' + method))), 30000);
  });
const ev = async (expression) => {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400));
  return r.result.value;
};

// ---- hledani prvku na strance ----
const FIND = `(loc) => {
  const lab = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || e.title || e.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ');
  const vis = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 1 && r.height > 1 && st.visibility !== 'hidden' && st.display !== 'none'; };
  let els = [];
  if (loc.css) els = [...document.querySelectorAll(loc.css)].filter(vis);
  else {
    const hit = (e) => (loc.contains ? lab(e).includes(loc.text) : lab(e) === loc.text);
    const inter = 'button,[role=button],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=link],a,summary,input,select,textarea,label,option';
    els = [...document.querySelectorAll(inter)].filter((e) => vis(e) && hit(e));
    if (!els.length) {
      els = [...document.querySelectorAll('body *')].filter((e) => vis(e) && hit(e));
      els = els.filter((e) => !els.some((o) => o !== e && e.contains(o)));
    }
  }
  const n = els.length;
  const e = els[(loc.nth || 1) - 1];
  if (!e) return { n };
  let scrolled = false;
  let r = e.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth || r.top < 0 || r.bottom > innerHeight) { e.scrollIntoView({ block: 'center', inline: 'nearest' }); scrolled = true; r = e.getBoundingClientRect(); }
  const cx = Math.max(r.left + 1, Math.min(r.right - 1, r.left + r.width / 2));
  const cy = Math.max(r.top + 1, Math.min(r.bottom - 1, r.top + r.height / 2));
  const top = document.elementFromPoint(cx, cy);
  const covered = !top || !(top === e || e.contains(top) || top.contains(e));
  const d = (x) => (x ? x.tagName.toLowerCase() + (x.id ? '#' + x.id : '') + (typeof x.className === 'string' && x.className ? '.' + x.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') : 'nothing');
  return { n, cx: Math.round(cx), cy: Math.round(cy), w: Math.round(r.width), h: Math.round(r.height), sx: window.screenX, sy: window.screenY, scrolled, covered, by: covered ? d(top) : undefined, el: d(e), label: lab(e).slice(0, 60), disabled: !!e.disabled || e.getAttribute('aria-disabled') === 'true' };
}`;
function parseLoc(s) {
  s = s.trim();
  let nth = 1;
  const m = / @@(\d+)$/.exec(s);
  if (m) {
    nth = Number(m[1]);
    s = s.slice(0, m.index);
  }
  if (s.startsWith('xy=')) {
    const [x, y] = s.slice(3).split(',').map(Number);
    return { xy: [x, y] };
  }
  if (s.startsWith('screen=')) {
    const [x, y] = s.slice(7).split(',').map(Number);
    return { screen: [x, y] };
  }
  if (s.startsWith('text~=')) return { text: s.slice(6), contains: true, nth };
  if (s.startsWith('text=')) return { text: s.slice(5), nth };
  if (s.startsWith('css=')) return { css: s.slice(4), nth };
  return { css: s, nth };
}
async function locate(s, { needVisible = true } = {}) {
  const loc = parseLoc(s);
  if (loc.screen) return { x: loc.screen[0], y: loc.screen[1], info: 'screen' };
  if (loc.xy) {
    const o = await ev('({ sx: window.screenX, sy: window.screenY })');
    return { x: Math.round((o.sx + loc.xy[0]) * K), y: Math.round((o.sy + loc.xy[1]) * K), info: 'xy' };
  }
  const r = await ev(`(${FIND})(${JSON.stringify(loc)})`);
  if (!r || r.cx === undefined) {
    if (needVisible) throw new Error(`not found: ${s} (matches: ${r ? r.n : 0})`);
    return null;
  }
  if (r.scrolled) {
    await sleep(250);
    const again = await ev(`(${FIND})(${JSON.stringify(loc)})`);
    if (again && again.cx !== undefined) Object.assign(r, again, { scrolled: true });
  }
  return { x: Math.round((r.sx + r.cx) * K), y: Math.round((r.sy + r.cy) * K), r, info: `${r.el} "${r.label}"${r.n > 1 ? ` (${loc.nth}/${r.n})` : ''}${r.scrolled ? ' scrolled' : ''}${r.disabled ? ' DISABLED' : ''}${r.covered ? ' COVERED by ' + r.by : ''}` };
}

// ---- okna a bezpecnost ----
let app = null; // { hwnd, pids }
async function findApp() {
  const r = await input({ op: 'find', process: PROC });
  app = { hwnd: r.win.hwnd, pids: r.pids, title: r.win.title };
  // Okno patrici vybranemu cili CDP. Pri vice oknech aplikace se pozna podle fokusu: okna se postupne aktivuji
  // (jako Alt+Tab) a cil hlasi document.hasFocus(). Otevreny nativni dialog se nerusi (okna pod nim jsou vypnuta).
  const w = await input({ op: 'wins', pids: app.pids });
  const frames = w.wins.filter((x) => x.cls === 'Tauri Window');
  if (frames.length <= 1 || w.wins.some((x) => x.cls === '#32770')) {
    if (frames.length === 1) app.hwnd = frames[0].hwnd;
    return;
  }
  const ordered = [...frames.filter((x) => x.title === pageTitle), ...frames.filter((x) => x.title !== pageTitle)];
  for (const f of ordered) {
    await input({ op: 'activate', hwnd: f.hwnd });
    await sleep(300);
    if (await ev('document.hasFocus()').catch(() => false)) {
      app.hwnd = f.hwnd;
      return;
    }
  }
  throw new Error('cannot tell which window belongs to the chosen page');
}
const ours = (pid) => app.pids.includes(pid);
// Dostane aplikaci do popredi. Kdyz je otevreny jeji nativni dialog, aktivuje ten (hlavni okno je pod nim vypnute
// a minimalizace s obnovenim by mu jen uskodila).
async function bringFront() {
  const w = await input({ op: 'wins', pids: app.pids });
  const dlg = w.wins.find((x) => x.cls === '#32770');
  if (dlg) {
    if (w.fg !== dlg.hwnd) await input({ op: 'activate', hwnd: dlg.hwnd });
    return;
  }
  if (w.wins.some((x) => x.hwnd === w.fg)) return;
  await input({ op: 'show', hwnd: app.hwnd });
}
async function ensurePoint(x, y) {
  let r = await input({ op: 'rootat', x, y });
  if (ours(r.win.pid)) return;
  await bringFront();
  await sleep(250);
  r = await input({ op: 'rootat', x, y });
  if (!ours(r.win.pid)) throw new Error(`point ${x},${y} belongs to another window: "${r.win.title}"`);
}
async function ensureKeyboard() {
  let r = await input({ op: 'fg' });
  if (ours(r.fg.pid)) return;
  await bringFront();
  await sleep(250);
  r = await input({ op: 'fg' });
  if (!ours(r.fg.pid)) throw new Error(`foreground window is not the app: "${r.fg.title}"`);
}
const VK = { ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, enter: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, del: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28, menu: 0x5d, apps: 0x5d, comma: 0xbc, period: 0xbe, minus: 0xbd, plus: 0xbb, slash: 0xbf };
function vks(combo) {
  return combo.toLowerCase().split('+').map((k) => {
    k = k.trim();
    if (VK[k] !== undefined) return VK[k];
    if (/^f([1-9]|1[0-2])$/.test(k)) return 0x6f + Number(k.slice(1));
    if (/^[a-z]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    if (/^[0-9]$/.test(k)) return 0x30 + Number(k);
    if (/^num[0-9]$/.test(k)) return 0x60 + Number(k.slice(3));
    if (/^0x[0-9a-f]+$/.test(k)) return parseInt(k, 16);
    throw new Error('unknown key ' + k);
  });
}
const LS = `(filter) => {
  const out = [];
  for (const e of document.querySelectorAll('button,[role=tab],[role=button],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=switch],a[href],input,select,textarea,summary')) {
    const r = e.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const st = getComputedStyle(e);
    if (st.visibility === 'hidden' || st.display === 'none') continue;
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
    const top = document.elementFromPoint(cx, cy);
    if (!top || !(top === e || e.contains(top) || top.contains(e))) continue;
    const label = (e.getAttribute('aria-label') || e.innerText || e.value || e.title || e.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
    if (filter && !label.toLowerCase().includes(filter.toLowerCase())) continue;
    const state = [e.disabled || e.getAttribute('aria-disabled') === 'true' ? 'off' : '', e.getAttribute('aria-pressed') === 'true' ? 'pressed' : '', e.getAttribute('aria-selected') === 'true' ? 'selected' : '', e.getAttribute('aria-checked') === 'true' || e.checked === true ? 'checked' : '', e.getAttribute('aria-expanded') === 'true' ? 'open' : ''].filter(Boolean).join(',');
    out.push([e.tagName.toLowerCase() + (e.id ? '#' + e.id : ''), label, state, Math.round(cx) + ',' + Math.round(cy)].join(' | '));
  }
  return out;
}`;
const ACTIVE = `(() => { const e = document.activeElement; if (!e) return null; const sel = getSelection(); return { el: e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 3).join('.') : ''), label: (e.getAttribute('aria-label') || e.title || '').slice(0, 60), value: typeof e.value === 'string' ? e.value.slice(0, 120) : undefined, text: e.isContentEditable || e.tagName === 'BODY' ? undefined : (e.innerText || '').trim().slice(0, 80), editable: e.isContentEditable || undefined, selection: sel && String(sel).slice(0, 120) || undefined }; })()`;

async function pickNative(like) {
  const w = await input({ op: 'wins', pids: app.pids });
  const cands = w.wins.filter((x) => x.hwnd !== app.hwnd);
  const pick = (like && w.wins.find((x) => x.title.includes(like))) || cands.find((x) => x.hwnd === w.fg) || cands.find((x) => x.cls === '#32770') || cands[0];
  if (!pick) throw new Error('no native window of the app (windows: ' + w.wins.map((x) => `${x.cls} "${x.title}"`).join(', ') + ')');
  return pick;
}

async function run(step) {
  const sp = step.indexOf(' ');
  const op = (sp < 0 ? step : step.slice(0, sp)).toLowerCase();
  let arg = sp < 0 ? '' : step.slice(sp + 1).trim();
  switch (op) {
    case 'click':
    case 'dblclick':
    case 'rclick':
    case 'hover': {
      const t = await locate(arg);
      if (t.r && t.r.covered) throw new Error(`covered: ${t.info}`);
      await ensurePoint(t.x, t.y);
      await input({ op: op === 'hover' ? 'move' : op, x: t.x, y: t.y });
      await sleep(op === 'hover' ? 350 : 220);
      return `${t.x},${t.y} ${t.info}`;
    }
    case 'mclick': {
      // mclick <modifikatory> <kde>: klik s drzenymi klavesami, napr. mclick ctrl text=Karta | mclick ctrl+shift css=.x
      const m = /^(\S+)\s+(.*)$/.exec(arg);
      if (!m) throw new Error('mclick <modifikatory> <kde>');
      const mods = vks(m[1]);
      const t = await locate(m[2]);
      if (t.r && t.r.covered) throw new Error('covered: ' + t.info);
      await ensurePoint(t.x, t.y);
      await ensureKeyboard();
      for (const vk of mods) await input({ op: 'keydown', vk });
      await sleep(80);
      try {
        await input({ op: 'click', x: t.x, y: t.y });
      } finally {
        await sleep(80);
        for (const vk of mods.reverse()) await input({ op: 'keyup', vk });
      }
      await sleep(220);
      return t.x + ',' + t.y + ' ' + t.info;
    }
    case 'wheel': {
      const m = /^(.*)\s+(-?\d+)$/.exec(arg);
      if (!m) throw new Error('wheel <kde> <kroky>');
      const t = await locate(m[1]);
      await ensurePoint(t.x, t.y);
      await input({ op: 'wheel', x: t.x, y: t.y, n: Number(m[2]) });
      await sleep(300);
      return `${t.x},${t.y} ${m[2]}`;
    }
    case 'drag': {
      const [a, b] = arg.split(' -> ');
      const p = await locate(a);
      const q = await locate(b);
      await ensurePoint(p.x, p.y);
      await input({ op: 'drag', x1: p.x, y1: p.y, x2: q.x, y2: q.y });
      await sleep(300);
      return `${p.x},${p.y} -> ${q.x},${q.y}`;
    }
    case 'type': {
      if (/^".*"$/s.test(arg)) arg = arg.slice(1, -1);
      const text = arg.replace(/\\(n|t|\\)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : '\\'));
      await ensureKeyboard();
      const r = await input({ op: 'type', b64: b64(text) });
      await sleep(150);
      return r.sent;
    }
    case 'key': {
      const codes = vks(arg);
      await ensureKeyboard();
      await input({ op: 'combo', vks: codes });
      await sleep(220);
      return '';
    }
    case 'hold': {
      // hold <zkratka> <pocet>: drzena klavesa nebo zkratka (modifikatory drzene, posledni klavesa se opakuje
      // bez pusteni, jako automaticke opakovani klavesnice)
      const m = /^(\S+)\s+(\d+)$/.exec(arg);
      if (!m) throw new Error('hold <zkratka> <pocet>');
      const codes = vks(m[1]);
      const last = codes.pop();
      await ensureKeyboard();
      for (const vk of codes) await input({ op: 'keydown', vk });
      await sleep(60);
      try {
        for (let i = 0; i < Number(m[2]); i++) {
          await input({ op: 'keydown', vk: last });
          await sleep(33);
        }
        await input({ op: 'keyup', vk: last });
      } finally {
        for (const vk of codes.reverse()) await input({ op: 'keyup', vk });
      }
      await sleep(220);
      return '';
    }
    case 'wait':
      await sleep(Number(arg) || 300);
      return '';
    case 'waitfor':
    case 'waitgone': {
      const m = /^(.*?)(?:\s+(\d+))?$/.exec(arg);
      const until = Date.now() + (Number(m[2]) || 6000);
      for (;;) {
        const t = await locate(m[1], { needVisible: false }).catch(() => null);
        if (op === 'waitfor' ? t : !t) return op === 'waitfor' ? t.info : 'gone';
        if (Date.now() > until) throw new Error(`${op} timed out: ${m[1]}`);
        await sleep(150);
      }
    }
    case 'eval':
      return cut(JSON.stringify(await ev(arg)) ?? 'undefined', 2500);
    case 'evalfile':
      return cut(JSON.stringify(await ev(readFileSync(arg, 'utf8'))) ?? 'undefined', 4000);
    case 'text': {
      const m = /^(.*?)(?:\s+(\d+))?$/.exec(arg);
      const loc = parseLoc(m[1]);
      const sel = loc.css ?? null;
      if (!sel) throw new Error('text needs a css selector');
      const v = await ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${(loc.nth || 1) - 1}]; return e ? (e.innerText ?? e.value ?? '') : null; })()`);
      if (v === null) throw new Error('not found: ' + sel);
      return cut(String(v).replace(/\n{2,}/g, '\n').trim(), Number(m[2]) || 1500);
    }
    case 'ls': {
      const v = await ev(`(${LS})(${JSON.stringify(arg)})`);
      return '\n    ' + v.slice(0, 70).join('\n    ') + (v.length > 70 ? `\n    …(+${v.length - 70})` : '');
    }
    case 'active':
      return JSON.stringify(await ev(ACTIVE));
    case 'title': {
      const f = await input({ op: 'fg' });
      return JSON.stringify({ page: await ev('document.title'), label: await ev(LABEL).catch(() => null), foreground: f.fg.title, ours: ours(f.fg.pid), focused: await ev('document.hasFocus()') });
    }
    case 'shot': {
      const r = await cdp('Page.captureScreenshot', { format: 'png' });
      writeFileSync(arg, Buffer.from(r.data, 'base64'));
      return 'saved';
    }
    case 'desk':
      await input({ op: 'shot', path64: b64(arg) });
      return 'saved';
    case 'crop': {
      // crop <png> <x> <y> <w> <h> (logicke souradnice obrazovky) | crop <png> native [cast titulku] (okno nativniho dialogu)
      const p = arg.split(/\s+/);
      let x, y, w, h;
      if (p[1] === 'native') {
        const nw = await pickNative(p.slice(2).join(' '));
        [x, y, w, h] = [nw.l, nw.t, nw.r - nw.l, nw.b - nw.t];
      } else [x, y, w, h] = p.slice(1).map(Number);
      await input({ op: 'crop', path64: b64(p[0]), x, y, w, h });
      return `saved ${x},${y} ${w}x${h}`;
    }
    case 'wins': {
      const w = await input({ op: 'wins', pids: app.pids });
      return '\n    ' + w.wins.map((x) => `${x.hwnd === w.fg ? '*' : ' '} ${x.cls} "${x.title}" ${x.l},${x.t}-${x.r},${x.b}${x.enabled ? '' : ' disabled'}${x.hwnd === app.hwnd ? ' (main)' : ''}`).join('\n    ');
    }
    case 'uia': {
      const w = await pickNative(arg);
      const r = await input({ op: 'uia', hwnd: w.hwnd, max: 90 });
      return `${w.cls} "${w.title}"\n    ` + r.items.map((i) => `${i.type} | ${i.name}${i.value ? ' = ' + i.value : ''} | ${i.x},${i.y}${i.en ? '' : ' off'}`).join('\n    ');
    }
    case 'nclick': {
      const m = /^(.*?)(?:\s+in=(.+))?$/.exec(arg);
      const w = await pickNative(m[2] || '');
      const r = await input({ op: 'uia', hwnd: w.hwnd, max: 400 });
      const clickable = r.items.filter((i) => i.type !== 'Text' && i.type !== 'Window');
      const it = clickable.find((i) => i.name === m[1]) || clickable.find((i) => i.name.replace(/\s*\(.*\)$/, '') === m[1]) || clickable.find((i) => i.name.startsWith(m[1])) || r.items.find((i) => i.name === m[1]);
      if (!it) throw new Error(`no native control "${m[1]}" in "${w.title}" (have: ${clickable.map((i) => i.name).filter(Boolean).slice(0, 25).join(' | ')})`);
      if (!it.en) throw new Error(`native control "${it.name}" is disabled`);
      const root = await input({ op: 'rootat', x: it.x, y: it.y });
      if (!ours(root.win.pid)) {
        await input({ op: 'activate', hwnd: w.hwnd });
        await sleep(250);
        const again = await input({ op: 'rootat', x: it.x, y: it.y });
        if (!ours(again.win.pid)) throw new Error(`point of "${it.name}" belongs to another window: "${again.win.title}"`);
      }
      await input({ op: 'click', x: it.x, y: it.y });
      await sleep(350);
      return `${it.x},${it.y} ${it.type} "${it.name}" in "${w.title}"`;
    }
    case 'target': {
      if (arg.startsWith('label=')) labelWanted = arg.slice(6);
      else {
        labelWanted = '';
        targetLike = arg;
      }
      const all = await connect();
      await findApp();
      return `now "${pageTitle}" (all: ${all.join(' | ')})`;
    }
    case 'escpak': {
      // escpak <pismeno> <ms> [kolik Esc]: Esc a pismeno presne <ms> po nem (rychleji, nez umi key + type)
      const [ch, gap, n = 1] = arg.split(/\s+/);
      await ensureKeyboard();
      const r = await input({ op: 'escthen', vk: ch.toUpperCase().charCodeAt(0), gap: Number(gap), n: Number(n) });
      await sleep(350);
      return `pismeno ${r.at.toFixed(1)} ms po Esc`;
    }
    case 'zabijpo':
    case 'zabijpri':
    case 'merprej': {
      // Enter a hned: zabijpo <ms> = nasilne ukonci aplikaci <ms> po Enteru | zabijpri <ms> <slozka> = <ms> po tom, co slozka vznikne
      // | merprej <slozka>|<soubor> = jen zmeri, kdy vzniknou. Cele stromy procesu (WebView2) konci hned po hlavnim.
      const kill = op !== 'merprej', m = /^([\d.]+)\s*(.*)$/.exec(arg);
      const [watch, file = ''] = kill ? [op === 'zabijpri' ? m[2] : ''] : arg.split('|');
      await ensureKeyboard();
      const main = (await input({ op: 'fg' })).fg.pid;
      const r = await input({ op: 'enterkill', pid: kill ? main : 0, pids: kill ? app.pids.filter((p) => p !== main) : [], watch: b64(watch), file: b64(file), ms: kill ? Number(m[1]) : 0, max: 15000 });
      const f = (x) => (x < 0 ? '-' : x.toFixed(2));
      return `slozka ${f(r.t[0])} soubor ${f(r.t[1])} konec ${f(r.t[2])}`;
    }
    case 'dialog': {
      // dialog [ms]: pocka na systemovy dialog aplikace (vyber slozky nebo souboru, otazka) a vypise jeho titulek
      for (const until = Date.now() + Number(arg || 8000); ; await sleep(100)) {
        const d = (await input({ op: 'wins', pids: app.pids })).wins.find((x) => x.cls === '#32770');
        if (d) return `"${d.title}"`;
        if (Date.now() > until) throw new Error('systemovy dialog se neukazal');
      }
    }
    case 'zpomal': // zpomal <n>: stranka bezi n-krat pomaleji (jen do konce tohoto K)
      await cdp('Emulation.setCPUThrottlingRate', { rate: Number(arg) || 1 });
      return '';
    case 'odpovez': {
      // odpovez <ano|ne> <ms> <altf4|krizek|nic>: potvrdi (klik na Select Folder/Open/Save, jinak Enter) nebo zrusi (Esc) otevreny systemovy dialog
      // a <ms> po jeho zmizeni zavre okno aplikace
      const [yes, gap = 0, how = 'nic'] = arg.split(/\s+/);
      const w = await input({ op: 'wins', pids: app.pids });
      const dlg = w.wins.find((x) => x.cls === '#32770'), win = w.wins.find((x) => x.hwnd === app.hwnd);
      if (!dlg) throw new Error('zadny systemovy dialog');
      if (w.fg !== dlg.hwnd) await input({ op: 'activate', hwnd: dlg.hwnd });
      const b = yes === 'ano' ? (await input({ op: 'uia', hwnd: dlg.hwnd, max: 400 })).items.find((i) => i.type !== 'Text' && i.en && /^(Select Folder|Vybrat složku|Open|Otevřít|Save|Uložit)$/.test(i.name.replace(/\s*\(.*\)$/, '').replace(/&/g, ''))) : null;
      const r = await input({ op: 'answerclose', dlg: dlg.hwnd, main: app.hwnd, confirm: yes === 'ano', cx: b ? b.x : -1, cy: b ? b.y : -1, gap: Number(gap), how: { altf4: 1, krizek: 2 }[how] ?? 0, x: win.r - 24, y: win.t + 16, max: 40000 });
      const f = (x) => (x < 0 ? '-' : x.toFixed(0));
      return `dialog pryc ${f(r.t[0])} okno povolene ${f(r.t[1])} zavreni ${f(r.t[2])} okno pryc ${f(r.t[3])} cas ${f(r.t[4])}`;
    }
    case 'size': {
      // size <sirka> <vyska> [x y]: vnejsi rozmer okna aplikace
      const [w, h, x = 0, y = 0] = arg.split(/\s+/).map(Number);
      const r = await input({ op: 'size', hwnd: app.hwnd, x, y, w, h });
      await sleep(400);
      return `${r.win.r - r.win.l}x${r.win.b - r.win.t} na ${r.win.l},${r.win.t}; stranka ${await ev('innerWidth + "x" + innerHeight')}`;
    }
    case 'krizek': {
      // krizek: klik skutecnou mysi na zavreni v titulku okna
      const w = await input({ op: 'wins', pids: app.pids });
      const m = w.wins.find((x) => x.hwnd === app.hwnd);
      await ensurePoint(m.r - 24, m.t + 16);
      await input({ op: 'click', x: m.r - 24, y: m.t + 16 });
      return `${m.r - 24},${m.t + 16}`;
    }
    case 'focus':
      await bringFront();
      return '';
    default:
      throw new Error('unknown step: ' + op);
  }
}

// Fyzicka mys a klavesnice jsou jedine: po dobu behu drzi spolecny zamek (stejny jako cdrive.mjs pro nativni dialogy).
const LOCK = join(process.env.RUNNER_TEMP || tmpdir(), 'native.lock');
async function lock() {
  const until = Date.now() + 120000;
  for (;;) {
    try {
      mkdirSync(LOCK);
      return;
    } catch {
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 60000) rmdirSync(LOCK);
      } catch {}
      if (Date.now() > until) throw new Error('native lock busy for 120 s');
      await sleep(200);
    }
  }
}
const unlock = () => {
  try {
    rmdirSync(LOCK);
  } catch {}
};
let failed = 0;
try {
  await lock();
  const ready = JSON.parse(await nextLine());
  if (!ready.ready) throw new Error('input server not ready');
  if (!ready.aware) console.log('! input server could not switch to physical pixels; native dialog positions may be off');
  await connect();
  await findApp();
  await bringFront();
  for (const raw of stepsText.split(/\r?\n/)) {
    let step = raw.trim();
    if (!step || step.startsWith('#')) continue;
    const optional = step.startsWith('?');
    if (optional) step = step.slice(1).trim();
    try {
      const out = await run(step);
      console.log(`> ${cut(step, 110)}${out ? '  =>  ' + out : ''}`);
    } catch (e) {
      console.log(`${optional ? '~' : '!'} ${cut(step, 110)}  =>  ${e.message}`);
      if (!optional) {
        failed++;
        if (!KEEP) break;
      }
    }
  }
} catch (e) {
  console.log('! ' + e.message + (psErr ? ' | ps: ' + psErr.slice(0, 300) : ''));
  failed++;
} finally {
  unlock();
  try {
    ws?.close();
  } catch {}
  ps.stdin.end();
  // Konec natvrdo: zavreni spojeni k oknu, ktere mezitim zaniklo, by jinak drzelo proces desitky sekund.
  setTimeout(() => {
    ps.kill();
    process.exit(failed ? 1 : 0);
  }, 400);
}
