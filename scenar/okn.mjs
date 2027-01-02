// Pomůcky pro zkoušky v okně aplikace: skutečná myš a klávesnice (input-server.ps1), čtení stránky a souboru na disku.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { LIB, OUT, USERPROFILE, LOCALAPPDATA, APPDATA } = process.env;
export const DOC = join(USERPROFILE, 'Documents', 'AIDraft');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
export const log = (...x) => { const l = new Date().toISOString().slice(11, 19) + ' ' + x.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' '); console.log(l.slice(0, 1200)); appendFileSync(join(OUT, 'zaznam.txt'), l + '\n'); };
/** ok: true / false / null (poznámka) */
export const vysledek = (ok, krok, pokus, text) => { const l = `${ok === null ? 'POZN' : ok ? 'OK' : 'CHYBA'} | ${krok} | ${pokus} | ${text}`; console.log(l); appendFileSync(join(OUT, 'souhrn.txt'), l + '\n'); return ok; };

// ---- myš a klávesnice
const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(LIB, 'input-server.ps1')], { stdio: ['pipe', 'pipe', 'pipe'] });
let psErr = ''; ps.stderr.on('data', (d) => (psErr += d));
const fronta = [], cekaji = [];
createInterface({ input: ps.stdout }).on('line', (l) => { if (!l.trim()) return; const w = cekaji.shift(); if (w) w(l); else fronta.push(l); });
const radek = () => new Promise((r) => (fronta.length ? r(fronta.shift()) : cekaji.push(r)));
const PRIPRAVEN = radek();
export const inp = async (c) => { await PRIPRAVEN; ps.stdin.write(JSON.stringify(c) + '\n'); const l = await Promise.race([radek(), sleep(60000).then(() => null)]); if (!l) throw new Error('vstupní server mlčí ' + psErr.slice(0, 200)); const r = JSON.parse(l); if (!r.ok) throw new Error('vstup ' + c.op + ': ' + r.error); return r; };
const VK = { ctrl: 0x11, shift: 0x10, alt: 0x12, enter: 0x0d, tab: 0x09, esc: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28 };
export const vks = (k) => k.toLowerCase().split('+').map((x) => VK[x] ?? (/^f\d+$/.test(x) ? 0x6f + +x.slice(1) : /^[a-z0-9]$/.test(x) ? x.toUpperCase().charCodeAt(0) : (() => { throw new Error('klávesa ' + x); })()));
export const konec = (kod = 0) => { try { ps.stdin.end(); ps.kill(); } catch {} setTimeout(() => process.exit(kod), 200); };

// ---- čtení stránky (funkce běží ve stránce)
const STAV = () => {
  const c = (s) => s.replace(/[\u200b\ufeff]/g, ''); const li = [...document.querySelectorAll('li.scene-item')]; const o = [], M = {}; let sc = -1;
  for (const [n, h] of CSS.highlights) { const t = n === 'cite' ? 'cite' : n.startsWith('bd-') ? 'bd' : n.startsWith('sn-') && n !== 'sn-active' ? 'sn' : ''; if (!t) continue;
    for (const r of h) { const e = r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer; const p = e?.closest?.('#script .el'); if (!p) continue; const q = document.createRange(); q.setStart(p, 0); q.setEnd(r.startContainer, r.startOffset); (M[p.dataset.id] ??= []).push(t + c(q.toString()).length + ':' + c(r.toString())); } }
  for (const e of document.querySelectorAll('#script .el')) { const id = e.dataset.id, t = c(e.textContent), z = [...new Set(M[id] ?? [])].sort().join(' ');
    if (e.dataset.type === 'scene') { sc++; o.push({ id, h: t, z, num: e.dataset.num ?? '', str: e.dataset.break ?? '', syn: li[sc]?.querySelector('.scene-synopsis')?.textContent ?? '', t: [] }); continue; }
    if (!o.length) o.push({ id: '', h: '(bez scény)', z: '', num: '', str: '', syn: '', t: [] });
    o.at(-1).t.push({ id, typ: e.dataset.type, t, z, str: e.dataset.break ?? '' }); }
  return o; };
const VYBER = () => { const s = getSelection(); const c = (x) => x.replace(/[\u200b\ufeff]/g, ''); const m = (n, o) => { if (!n) return null; const e = (n.nodeType === 3 ? n.parentElement : n).closest?.('#script .el') ?? (n.id === 'script' ? n.children[Math.min(o, n.children.length - 1)] : null); if (!e) return { id: null, off: 0 }; if (!e.contains(n)) return { id: e.dataset.id, off: 0 }; const q = document.createRange(); q.setStart(e, 0); q.setEnd(n, o); return { id: e.dataset.id, off: c(q.toString()).length }; }; return { a: m(s.anchorNode, s.anchorOffset), b: m(s.focusNode, s.focusOffset), text: c(s.toString()) }; };
/** odstavec do viditelné části stránky scénáře (panely a plovoucí lišta ho nesmí krýt) */
const NAHORU = (id, znovu) => { const p = document.querySelector(`#script .el[data-id="${id}"]`); if (!p) return false; let k = p.parentElement; while (k && !(k.scrollHeight > k.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(k).overflowY))) k = k.parentElement; const v = (k ?? document.documentElement).getBoundingClientRect(), r = p.getBoundingClientRect(); const top = v.top + 15, bot = v.bottom - 75; if (!znovu && r.top >= top && r.bottom <= bot) return true; if (!k) { p.scrollIntoView({ block: "center" }); return true; } k.scrollTop += r.top - (v.top + (v.height - Math.min(r.height, v.height)) * (znovu ? 0.2 : 0.4)); return true; };
const BOD = (id, off) => { const p = document.querySelector(`#script .el[data-id="${id}"]`); if (!p) return null; const w = document.createTreeWalker(p, 4); const uz = []; let n, len = 0; while ((n = w.nextNode())) for (let i = 0; i < n.length; i++) if (!/[\u200b\ufeff]/.test(n.data[i])) { uz.push([n, i]); len++; }
  if (off < 0 || off > len) off = len; const b = p.getBoundingClientRect(); let x = b.x + 3, y = b.y + Math.min(b.height / 2, 12); if (len) { const [m, i] = uz[off === len ? len - 1 : off]; const q = document.createRange(); q.setStart(m, i); q.setEnd(m, i + 1); const r = [...q.getClientRects()].at(off === len ? -1 : 0); x = off === len ? r.right + 1 : r.left + 0.5; y = r.top + r.height / 2; }
  const e = document.elementFromPoint(x, y); return { x, y, off, len, sx: screenX, sy: screenY, tady: e?.closest?.('#script .el')?.dataset.id === id, kryje: e ? e.tagName + '.' + e.className : '' }; };
const NAJDI = (k) => { const vid = (e) => { const r = e.getBoundingClientRect(); return r.width > 3 && r.height > 3 && getComputedStyle(e).visibility !== 'hidden'; }; let l = [...document.querySelectorAll(k.css ?? 'button,[role=menuitem],[role=option],a[href],summary')].filter(vid); if (k.text) l = l.filter((e) => e.textContent.trim() === k.text || e.getAttribute('aria-label') === k.text); if (k.cast) l = l.filter((e) => (e.textContent + ' ' + (e.getAttribute('aria-label') ?? '')).includes(k.cast)); const e = l.at(k.n ?? 0); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, sx: screenX, sy: screenY, t: (e.textContent.trim() || e.getAttribute('aria-label') || '').slice(0, 80) }; };

export class Okno {
  constructor(kdo = 'a') { this.kdo = kdo; this.port = kdo === 'b' ? 9334 : 9333; this.proc = kdo === 'b' ? 'AIDraft-Test2' : 'AIDraft-Test'; this.n = 0; this.ceka = new Map(); }
  app(co, ...x) { try { return execFileSync(process.execPath, [join(LIB, 'app.mjs'), co, this.kdo, ...x.map(String)], { encoding: 'utf8', timeout: 75000 }).trim(); } catch (e) { return (e.stdout || e.message).trim(); } }
  async start(soubor) { const r = this.app('start', ...(soubor ? [soubor] : [])); log('start:', r); if (!/načteno|nacteno/.test(r)) throw new Error('aplikace nenastartovala: ' + r); await this.pripoj(); }
  async pripoj(stitek = 'main') { this.hwnd = null; for (let i = 0; i < 60; i++) { try { const l = (await (await fetch(`http://127.0.0.1:${this.port}/json`)).json()).filter((t) => t.type === 'page'); for (const t of l) { await this.otevri(t); if ((await this.ev('window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null')) === stitek) { if (stitek !== 'main') this.hwnd = (await inp({ op: 'fg' })).fg.hwnd; return; } } } catch {} await sleep(250); } throw new Error('okno ' + stitek + ' nenalezeno'); }
  async otevri(t) { try { this.ws?.close(); } catch {} const ws = (this.ws = new WebSocket(t.webSocketDebuggerUrl)); ws.onmessage = (e) => { const m = JSON.parse(e.data); const p = this.ceka.get(m.id); if (p) { this.ceka.delete(m.id); m.error ? p[1](new Error(m.error.message)) : p[0](m.result); } }; await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('CDP')); }); }
  cdp(method, params = {}) { const id = ++this.n; return new Promise((r, j) => { this.ceka.set(id, [r, j]); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.ceka.delete(id)) j(new Error('stránka neodpovídá')); }, 20000); }); }
  async ev(f, ...a) { const r = await this.cdp('Runtime.evaluate', { expression: typeof f === 'string' ? f : `(${f})(${a.map((x) => JSON.stringify(x)).join(',')})`, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 300)); return r.result?.value; }
  async cekej(f, ms = 8000, ...a) { const t0 = Date.now(); for (;;) { const v = await this.ev(f, ...a).catch(() => null); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(120); } }
  async napred() { if (!this.hwnd) { const f = await inp({ op: 'find', process: this.proc }); this.hwnd = f.win.hwnd; this.pids = f.pids; } const { fg } = await inp({ op: 'fg' }); if (fg.hwnd !== this.hwnd) { const r = await inp({ op: 'activate', hwnd: this.hwnd }); if (r.fg.hwnd !== this.hwnd) throw new Error('okno není v popředí: ' + r.fg.title); await sleep(250); } }
  async velikost(w = 1700, h = 1030) { await this.napred(); await inp({ op: 'size', hwnd: this.hwnd, x: 0, y: 0, w, h }); await sleep(500); }
  async key(k, wait = 200, n = 1) { await this.napred(); for (let i = 0; i < n; i++) await inp({ op: 'combo', vks: vks(k) }); await sleep(wait); }
  /** podržená klávesa: opakovaný stisk jako u skutečné klávesnice, uvolnění až na konci */
  async drz(k, n, mezera = 32) { await this.napred(); const [v] = vks(k); for (let i = 0; i < n; i++) { await inp({ op: 'keydown', vk: v }); await sleep(i ? mezera : 250); } await inp({ op: 'keyup', vk: v }); await sleep(100); }
  async pis(t, mezera = 25) { await this.napred(); return (await inp({ op: 'type', b64: b64(t), delay: mezera })).sent; }
  async klikXY(x, y, op = 'click') { await this.napred(); await inp({ op, x: Math.round(x), y: Math.round(y) }); }
  async klikni(k, wait = 400, ms = 6000) { if (typeof k === 'string') k = { css: k }; const t0 = Date.now(); let b; while (!(b = await this.ev(NAJDI, k)) && Date.now() - t0 < ms) await sleep(150); if (!b) throw new Error('prvek není: ' + JSON.stringify(k)); await this.klikXY(b.sx + b.x, b.sy + b.y); await sleep(wait); return b.t; }
  async prikaz(t) { await this.key('ctrl+k', 150); if (!(await this.cekej(() => document.activeElement?.className === 'pal-input', 5000))) throw new Error('paleta se neotevřela'); await this.pis(t, 5); const ok = await this.cekej((x) => (document.querySelector('.pal-list [aria-selected=true]')?.textContent || '').includes(x), 4000, t.slice(0, 40)); if (!ok) { const l = await this.ev(() => [...document.querySelectorAll('.pal-list [role=option]')].slice(0, 6).map((e) => e.textContent).join(' / ')); await this.key('esc'); throw new Error('příkaz není: ' + t + ' | ' + l); } await this.key('enter', 500); }
  vybrano() { return this.ev(VYBER); }
  async bod(id, off) { if (!(await this.ev(NAHORU, id))) throw new Error('odstavec není: ' + id); await sleep(120); const b = await this.ev(BOD, id, off); if (!b.tady && b.len) { await sleep(600); await this.ev(NAHORU, id, true); await sleep(300); const c = await this.ev(BOD, id, off); if (!c.tady) log('POZOR bod kryje', c.kryje, id, off); return c; } return b; }
  /** kurzor kliknutím myší na místo v odstavci (off < 0 = konec) */
  async kam(id, off = 0) { for (let i = 0; i < 3; i++) { const b = await this.bod(id, off); await this.klikXY(b.sx + b.x, b.sy + b.y); await sleep(150); let s = await this.vybrano(); for (let k = 0; k < 4 && s.a?.id === id && s.a.off !== b.off && Math.abs(s.a.off - b.off) < 4; k++) { await this.key(s.a.off < b.off ? 'right' : 'left', 80); s = await this.vybrano(); } if (s.a?.id === id && s.a.off === b.off && !s.text) return s; log('kurzor jinde:', s, 'chtěl', id, b.off); await sleep(400); } throw new Error(`kurzor se nepodařilo dát na ${id}:${off}`); }
  /** výběr myší: klik na začátek, Shift+klik na konec */
  async vyber(a, x, b, y) { for (let i = 0; i < 3; i++) { await this.kam(a, x); const p = await this.bod(b, y); await this.napred(); await inp({ op: 'keydown', vk: 0x10 }); await inp({ op: 'click', x: Math.round(p.sx + p.x), y: Math.round(p.sy + p.y) }); await inp({ op: 'keyup', vk: 0x10 }); await sleep(200); let s = await this.vybrano(); for (let k = 0; k < 4 && s.b?.id === b && s.b.off !== p.off && Math.abs(s.b.off - p.off) < 4; k++) { await this.key(s.b.off < p.off ? 'shift+right' : 'shift+left', 80); s = await this.vybrano(); } if (s.b?.id === b && s.b.off === p.off && s.a.id === a) return s; log('výběr jiný:', s.a, s.b, 'chtěl', b, p.off); } throw new Error(`výběr ${a}:${x} – ${b}:${y} se nepodařil`); }
  async trojklik(id, off = 5) { const p = await this.bod(id, off); await this.napred(); for (let i = 0; i < 3; i++) await inp({ op: 'click', x: Math.round(p.sx + p.x), y: Math.round(p.sy + p.y) }); await sleep(250); return this.vybrano(); }
  async stav(klid = 350) { let p = null; for (let i = 0; i < 20; i++) { const z = await this.ev(STAV); const t = JSON.stringify(z); if (t === p) return z; p = t; await sleep(klid); } return this.ev(STAV); }
  async panel() { for (let i = 0; i < 3; i++) { if (await this.cekej(() => [...CSS.highlights.keys()].some((k) => k.startsWith('bd-')), 1500)) return true; await this.prikaz('Rozpis scény'); await sleep(500); } return false; }
  async snimek(n) { await inp({ op: 'shot', path64: b64(join(OUT, n + '.png')) }); }
  /** Ctrl+S, počká na uložení a přečte soubor */
  async uloz(nazev) { await this.key('ctrl+s', 300); await this.cekej(() => !document.title.startsWith('• '), 8000); await sleep(300); return disk(nazev); }
  /** zavření Alt+F4: počká na konec procesu */
  async zavri(ms = 15000) { await this.key('alt+f4', 0); const r = this.app('konec', ms); this.hwnd = null; return r; }
}

// ---- soubor projektu
export const cesta = (nazev) => join(DOC, nazev, nazev + '.aidraft.json');
export const disk = (nazev) => { const p = JSON.parse(readFileSync(cesta(nazev), 'utf8')); const M = {}; const m = (k, x) => { const b = p.blocks.find((y) => y.id === x.blockId); (M[x.blockId] ??= []).push(k + x.start + ':' + (b ? b.text.slice(x.start, x.end) : '(odstavec není)')); };
  p.notes.forEach((x) => m('sn', x)); (p.research?.cites ?? []).forEach((x) => m('cite', x)); (p.bible.marks ?? []).forEach((x) => m('bd', x)); const o = [];
  for (const b of p.blocks) { const z = (M[b.id] ?? []).sort().join(' '); if (b.type === 'scene') { o.push({ id: b.id, h: b.text, z, syn: b.synopsis ?? '', barva: b.color ?? '', zab: (p.shots ?? []).filter((s) => s.sceneId === b.id).length, cislo: p.sceneLock?.numbers?.[b.id] ?? '', t: [] }); continue; } if (!o.length) o.push({ id: '', h: '(bez scény)', z: '', syn: '', zab: 0, t: [] }); o.at(-1).t.push({ id: b.id, typ: b.type, t: b.text, z, dual: b.dual ?? 0, obr: b.img ? (p.scriptImages?.[b.img.src] ? 'obrázek' : 'CHYBÍ OBRÁZEK') : '' }); }
  const osirele = Object.keys(M).filter((id) => !p.blocks.some((b) => b.id === id)); const o2 = Object.assign(o, {}); return { s: o2, p, osirele, zabMimo: (p.shots ?? []).filter((s) => !p.blocks.some((b) => b.id === s.sceneId)).length }; };
/** řádky na porovnání: nadpis, synopse, odstavce se značkami */
export const radky = (z, ids = false) => z.flatMap((s) => [`# ${s.h || '(prázdné)'} [${s.syn || '–'}]${s.z ? ' {' + s.z + '}' : ''}${ids ? ' ' + s.id : ''}`, ...s.t.map((x) => `${x.typ}: ${x.t}${x.z ? ' {' + x.z + '}' : ''}${ids ? ' ' + x.id : ''}`)]);
export const stejne = (a, b, ids = false) => JSON.stringify(radky(a, ids)) === JSON.stringify(radky(b, ids));
export const rozdil = (je, ma, ids = false) => { const x = radky(je, ids), y = radky(ma, ids), l = []; for (let i = 0; i < Math.max(x.length, y.length) && l.length < 4; i++) if (x[i] !== y[i]) l.push(`ř. ${i}: je „${x[i] ?? '(nic)'}“, má být „${y[i] ?? '(nic)'}“`); return l.join('; '); };
export const kratce = (z) => z.map((s) => `${(s.h || '(prázdné)').replace(/^(INT|EXT)\. /, '')}[${s.syn || '–'}]${s.zab ? '+záběr' : ''}`).join(' · ');
/** scéna bez vazeb (kopie) */
export const kopie = (s) => ({ ...s, id: null, syn: '', z: '', t: s.t.map((x) => ({ ...x, id: null, z: '' })) });

export const cisto = async (o) => { o.app('zabij'); await sleep(400); for (const d of [join(LOCALAPPDATA, 'org.aidraft.app.test'), join(APPDATA, 'org.aidraft.app.test'), DOC]) for (let i = 0; i < 10; i++) { try { rmSync(d, { recursive: true, force: true }); break; } catch { await sleep(300); } } };
/** soubor projektu z předlohy, aplikace spuštěná s ním, kurzor ve scénáři */
export const otevri = async (vzor, nazev, uprav) => { const o = new Okno('a'); await cisto(o); const p = JSON.parse(readFileSync(vzor, 'utf8')); p.meta.title = nazev; uprav?.(p); mkdirSync(join(DOC, nazev), { recursive: true }); writeFileSync(cesta(nazev), JSON.stringify(p, null, 2)); await o.start(cesta(nazev)); await o.velikost(); await doScenare(o); return o; };
export const doScenare = async (o) => { if (await o.ev(`document.body.classList.contains('hub-open')`)) await o.klikni({ cast: 'Pokračovat v psaní' }, 800); if (!(await o.cekej(() => document.querySelectorAll('#script .el').length > 1 && !document.body.classList.contains('hub-open'), 10000))) throw new Error('scénář se neotevřel'); await sleep(500); };
/** Poznámkový blok: napíše text, označí a zkopíruje; vrátí, co je ve schránce */
export const blok = async (text) => { const p = spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }); p.unref(); let w = null; for (let i = 0; i < 30 && !w; i++) { await sleep(300); const ids = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Process notepad -ErrorAction SilentlyContinue).Id -join ","'], { encoding: 'utf8' }).trim().split(',').filter(Boolean).map(Number); if (ids.length) w = (await inp({ op: 'wins', pids: ids })).wins.find((x) => /notepad/i.test(x.cls + x.title)); } if (!w) throw new Error('Poznámkový blok se neotevřel'); await inp({ op: 'activate', hwnd: w.hwnd }); await sleep(400); const { fg } = await inp({ op: 'fg' }); if (fg.hwnd !== w.hwnd) throw new Error('Poznámkový blok není v popředí: ' + fg.title); await inp({ op: 'type', b64: b64(text), delay: 15 }); await inp({ op: 'combo', vks: vks('ctrl+a') }); await sleep(150); await inp({ op: 'combo', vks: vks('ctrl+c') }); await sleep(300); return { schranka: schranka(), zavri: () => { try { execFileSync('taskkill', ['/F', '/IM', 'notepad.exe'], { stdio: 'ignore' }); } catch {} } }; };
export const schranka = () => execFileSync('powershell.exe', ['-NoProfile', '-Sta', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'], { encoding: 'utf8' }).replace(/\r/g, '').trim();
/** spustí pokusy jeden po druhém; chyba skriptu se zapíše se snímkem a jde se dál */
export const pokusy = async (krok, n, f) => { for (let i = 1; i <= n; i++) { try { await f(i); } catch (e) { vysledek(false, krok, i, 'skript nedoběhl: ' + e.message); log(e.stack ?? ''); await inp({ op: 'shot', path64: b64(join(OUT, `chyba-${krok.replace(/\W+/g, '-')}-${i}.png`)) }).catch(() => {}); } } };
