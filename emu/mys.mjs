// The real mouse and keyboard (SendInput) for one app window: const m = await mys('A', user); positions are the
// page's CSS pixels (added to the window's place on the screen). Before each input the window must be in front.
import { spawn, execFileSync } from 'node:child_process'; import { createInterface } from 'node:readline'; import { readFileSync } from 'node:fs';
import { APPS, sleep } from './web/webusers.mjs';
const VK = { ctrl: 0x11, shift: 0x10, alt: 0x12, enter: 0x0d, tab: 0x09, esc: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28 };
const vk = (k) => VK[k] ?? (/^f\d+$/.test(k) ? 0x6f + Number(k.slice(1)) : k.toUpperCase().charCodeAt(0));
let server = null;
async function start() {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', process.env.LIB + '/input-server.ps1'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const w = [], q = []; createInterface({ input: ps.stdout }).on('line', (l) => { if (l.trim()) (w.shift() ?? ((x) => q.push(x)))(l); });
  const next = () => new Promise((r) => (q.length ? r(q.shift()) : w.push(r)));
  const s = { op: async (c) => { ps.stdin.write(JSON.stringify(c) + '\n'); const r = JSON.parse(await next()); if (!r.ok) throw new Error('vstup: ' + r.error); return r; }, end: () => ps.stdin.end() };
  await next(); return s; // the first line = ready
}
export const konecMysi = () => { server?.then((s) => s.end()); server = null; };
export async function mys(name, u) {
  server ??= start(); const s = await server;
  const pid = Number(readFileSync(`${process.env.RUNNER_TEMP}/okno-${APPS[name].w}.pid`, 'utf8'));
  const win = async () => { const r = await s.op({ op: 'wins', pids: [pid] }); const w = r.wins.filter((x) => x.cls === 'Tauri Window'); return { fg: r.fg, w: w[0], all: r.wins }; };
  const front = async () => { for (let i = 0; i < 5; i++) { const a = await win(); if (!a.w) throw new Error(name + ': okno aplikace není'); if (a.fg === a.w.hwnd) return; await s.op({ op: 'activate', hwnd: a.w.hwnd }); await sleep(250); } throw new Error(name + ': okno se nedostalo do popředí'); };
  const at = async (p) => { const o = await u.ev('({x:screenX,y:screenY})'); return { x: Math.round(o.x + p.x), y: Math.round(o.y + p.y) }; };
  return {
    /** Native messages and questions of the app: [{ hwnd, title, text, buttons: [{ name, x, y }] }] */
    dialogs: async () => { const o = []; for (const w of (await win()).all.filter((x) => x.cls === '#32770')) { const r = await s.op({ op: 'uia', hwnd: w.hwnd, max: 60 }).catch(() => null); if (r) o.push({ hwnd: w.hwnd, title: w.title, text: r.items.filter((i) => i.type === 'Text').map((i) => i.name).join(' ').replace(/\s+/g, ' ').trim(), buttons: r.items.filter((i) => i.type === 'Button' && i.name && !/^(Close|Zavřít okno)$/.test(i.name)).map((i) => ({ name: i.name.replace(/&/g, ''), x: i.x, y: i.y })), raw: r.items.map((i) => `${i.type}|${i.name.slice(0, 40)}|${i.en}`).join(' ; ') }); } return o; },
    /** Clicks a button of a native message with the real mouse: answer(dialog, /^OK/) */
    answer: async (d, re) => { const b = d.buttons.find((x) => re.test(x.name)); await s.op({ op: 'activate', hwnd: d.hwnd }); await sleep(200); if (!b && d.buttons.length < 2) { await s.op({ op: 'combo', vks: [VK.enter] }); await sleep(400); return 'Enter'; } if (!b) throw new Error(name + ': v okně „' + d.text + '“ není tlačítko ' + re + ': ' + d.raw); await s.op({ op: 'click', x: b.x, y: b.y }); await sleep(400); return b.name; },
    /** A key for the window in front, whatever it is (a native dialog). */
    rawKey: async (c, w = 120) => { await s.op({ op: 'combo', vks: c.split('+').map(vk) }); await sleep(w); },
    at,
    /** A drag that lasts: slowDrag(from, to, ms); the colleague can type meanwhile. */
    slowDrag: async (a, b, ms = 2600) => { await front(); const p = await at(a), q = await at(b); await new Promise((r, j) => { const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', process.env.EMU + '/tah.ps1', p.x, p.y, q.x, q.y, ms].map(String), { stdio: ['ignore', 'pipe', 'inherit'] }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.on('close', () => (/stisk[\s\S]*pusteno/.test(o) ? r() : j(new Error('tah: ' + o)))); }); await sleep(120); },
    /** Keys by their place on the keyboard (scan codes), so the layout of the window applies, dead keys included. Returns the layout. */
    strokes: async (codes, gap = 45) => { await front(); return new Promise((r, j) => { const c = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', process.env.EMU + '/uhozy.ps1', '-Kody', codes, '-Mezera', String(gap)], { stdio: ['ignore', 'pipe', 'inherit'] }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.on('close', (k) => (k ? j(new Error('úhozy: ' + k)) : r(o.trim()))); }); },
    /** Click with Shift held: selects from the caret up to there. */
    shiftClick: async (p) => { await front(); const q = await at(p); await s.op({ op: 'keydown', vk: VK.shift }); await s.op({ op: 'click', ...q }); await s.op({ op: 'keyup', vk: VK.shift }); await sleep(120); },
    clipboard: (ps) => execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Set-Clipboard -Value (' + ps + ')']),
    front, windows: async () => (await win()).all.map((x) => `[${x.cls}] ${x.title}`),
    place: async (x, y, w, h) => u.ev(`(async()=>{const i=window.__TAURI_INTERNALS__;return i?String(i.metadata?.currentWindow?.label):''})()`),
    click: async (p, op = 'click') => { await front(); const q = await at(p); await s.op({ op, ...q }); await sleep(120); },
    drag: async (a, b) => { await front(); const p = await at(a), q = await at(b); await s.op({ op: 'drag', x1: p.x, y1: p.y, x2: q.x, y2: q.y }); await sleep(120); },
    type: async (t, delay = 55) => { await front(); await s.op({ op: 'type', b64: Buffer.from(t, 'utf8').toString('base64'), delay }); },
    key: async (c, w = 120) => { await front(); await s.op({ op: 'combo', vks: c.split('+').map(vk) }); await sleep(w); },
    /** Holds a key while others are pressed: hold('shift', 'right', 12). */
    hold: async (h, k, n) => { await front(); await s.op({ op: 'keydown', vk: vk(h) }); for (let i = 0; i < n; i++) { await s.op({ op: 'combo', vks: [vk(k)] }); await sleep(25); } await s.op({ op: 'keyup', vk: vk(h) }); await sleep(100); },
    shot: async (f) => s.op({ op: 'shot', path64: Buffer.from(f, 'utf8').toString('base64') }),
  };
}
