// Two accounts in two windows of the Windows app (WebView2): A = AIDraft-Test on port 9333, B = AIDraft-Test2 on 9334.
// The same interface as webusers.mjs for the web, so the web scenarios run in the app's window unchanged. Input goes
// through the debugging port (works for a window in the background); the real mouse and keyboard are in mys.mjs.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const ACC = process.env.OKNO_ACC, LIB = process.env.LIB;
export const APPS = { A: { w: 'a', port: 9333, proc: 'AIDraft-Test' }, B: { w: 'b', port: 9334, proc: 'AIDraft-Test2' } };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = { Enter: [13, '\r'], Escape: [27], Tab: [9], Backspace: [8], Delete: [46], ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40], Home: [36], End: [35], F7: [118] };
const LABEL = 'window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null';
const pages = async (port) => (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(4000) })).json()).filter((t) => t.type === 'page');
export const app = (what, w, ...a) => { try { return execFileSync('node', [LIB + '/app.mjs', what, w, ...a], { encoding: 'utf8' }).trim(); } catch (e) { return String(e.stdout || e.message).trim(); } };

export async function connect({ maxMs = 170000 } = {}) {
  const guard = setTimeout(() => { console.log('HLIDAC: cas vyprsel (' + maxMs / 1000 + ' s)'); process.exit(2); }, maxMs);
  const users = new Set();
  const secrets = Object.values(JSON.parse(readFileSync(ACC, 'utf8')));
  const mask = (s) => { let t = String(s ?? ''); for (const a of secrets) t = t.split(a.password).join('***'); return t; };

  class User {
    constructor(name, port) { Object.assign(this, { name, port, dialogs: [], errors: [], answer: true, promptText: undefined, on: {}, n: 0, wait: new Map() }); }
    /** Attaches to a page (a window) of this app. */
    async attach(t, focus = true) {
      this.target = t.id; const ws = (this.ws = new WebSocket(t.webSocketDebuggerUrl));
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error(this.name + ': okno neodpovida')); });
      ws.onclose = () => { this.gone = true; for (const w of this.wait.values()) { clearTimeout(w.t); w.j(new Error(this.name + ': okno je zavrene')); } this.wait.clear(); };
      ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.id && this.wait.has(d.id)) { const w = this.wait.get(d.id); this.wait.delete(d.id); clearTimeout(w.t); d.error ? w.j(new Error(w.m + ': ' + d.error.message)) : w.r(d.result); return; }
        if (this.on[d.method]) this.on[d.method](d.params);
        if (d.method === 'Page.javascriptDialogOpening') {
          const ok = typeof this.answer === 'function' ? this.answer(d.params) : this.answer;
          this.dialogs.push({ typ: d.params.type, text: d.params.message, odpoved: ok ? 'OK' : 'Zrušit' });
          this.send('Page.handleJavaScriptDialog', { accept: !!ok, promptText: this.promptText ?? d.params.defaultPrompt }).catch(() => {});
        } else if (d.method === 'Runtime.exceptionThrown') this.errors.push(String(d.params.exceptionDetails?.exception?.description || d.params.exceptionDetails?.text || '').slice(0, 300));
      };
      await Promise.all([this.send('Page.enable'), this.send('Runtime.enable'), this.send('Network.enable')]);
      if (focus) await this.focusEmu(true);
      return this;
    }
    /** The page thinks it has the focus also in the background. Off = the truth (for the real keyboard). */
    focusEmu(on) { return this.send('Emulation.setFocusEmulationEnabled', { enabled: !!on }); }
    send(method, params = {}, ms = 15000) { return new Promise((r, j) => { const id = ++this.n; this.wait.set(id, { r, j, m: method, t: setTimeout(() => { this.wait.delete(id); j(new Error(this.name + ': timeout ' + method)); }, ms) }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    async ev(e) { const r = await this.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(this.name + ': ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
    /** Najde viditelny prvek. f: { text, part, css, nth, all } – hleda v nejvrchnejsim otevrenem dialogu, s all v cele strance. */
    async find(f) {
      return this.ev(`(()=>{const f=${JSON.stringify(typeof f === 'string' ? { text: f } : f)};const vis=e=>{const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'};
        const dl=[...document.querySelectorAll('dialog[open]')];const root=f.all||!dl.length?document:dl[dl.length-1];
        let l=[...root.querySelectorAll(f.css||'button,a,[role=button],[role=menuitem],[role=tab],[role=option],label,summary,.ctx-item')].filter(vis);
        const t=e=>(e.textContent||'').replace(/\\s+/g,' ').trim();if(f.text)l=l.filter(e=>f.part?t(e).includes(f.text):t(e)===f.text);if(f.title)l=l.filter(e=>((e.title||'')+(e.getAttribute('aria-label')||'')).includes(f.title));
        const onTop=e=>{const r=e.getBoundingClientRect();const h=document.elementFromPoint(Math.min(innerWidth-1,Math.max(0,r.left+r.width/2)),Math.min(innerHeight-1,Math.max(0,r.top+r.height/2)));return h===e||e.contains(h)||(h&&h.contains(e)&&h.tagName==='LABEL')};
        for(const e of l){e.scrollIntoView({block:'center',inline:'nearest'});if(!f.covered&&!onTop(e))continue;if(f.nth&&f.nth-->1)continue;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,t:t(e).slice(0,60),d:!!e.disabled,tag:e.tagName}}
        return l.length?{covered:l.length}:null})()`);
    }
    async click(f, { button = 'left', count = 1, wait: w = 500, must = true, mods = 0 } = {}) {
      const p = await this.find(f); const what = typeof f === 'string' ? f : f.text || f.title || f.css;
      if (!p || p.covered) { if (must) throw new Error(`${this.name}: ${p ? 'zakryté' : 'nenalezeno'}: ${what}`); return null; }
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      for (let i = 1; i <= count; i++) for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button, clickCount: i, modifiers: mods });
      await sleep(w); return p;
    }
    async key(combo, { wait: w = 200 } = {}) {
      const parts = combo.split('+'); const k = parts.pop(); const mods = (parts.includes('alt') ? 1 : 0) | (parts.includes('ctrl') ? 2 : 0) | (parts.includes('shift') ? 8 : 0);
      const [vk, text] = KEYS[k] || [k.toUpperCase().charCodeAt(0), mods & 3 ? undefined : k]; const code = KEYS[k] ? k : /[0-9]/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase();
      await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, text });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods }); await sleep(w);
    }
    async type(text, ms = 15) { for (const c of text) { if (c === '\n') await this.key('Enter', { wait: ms }); else { await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c }); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }); await sleep(ms); } } }
    async fill(css, value) { await this.click({ css }, { wait: 100 }); await this.key('ctrl+a', { wait: 50 }); await this.type(value, 5); }
    text(css) { return this.ev(css ? `(document.querySelector(${JSON.stringify(css)})||{}).innerText||''` : `(()=>{const d=[...document.querySelectorAll('dialog[open]')].pop();return ((d||document.body||{}).innerText||'').replace(/[ \\t]+/g,' ')})()`); }
    async waitFor(re, ms = 10000, css) { const t0 = Date.now(); let s = ''; do { s = await this.text(css).catch(() => ''); if (re.test(s)) return s; await sleep(250); } while (Date.now() - t0 < ms); return null; }
    /** Stav: titulek, ucet, stav sdileni, dialogy stranky, viditelne hlasky. */
    async state() { return mask(await this.ev(`(()=>{const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0};const leaf=[...document.querySelectorAll('body *')].filter(e=>e.children.length===0&&vis(e)).map(e=>(e.textContent||'').trim());const st=[...new Set(leaf.filter(t=>t.length<220&&/Sdílí|sdíleno živě|synchroniz|Uloženo|Neuloženo|jen pro čtení|čeká|Konflikty: [1-9]|nemáte přístup|sloučen/.test(t)))].slice(0,6);const d=[...document.querySelectorAll('dialog[open]')].map(x=>x.innerText.replace(/\\s+/g,' ').slice(0,260));return JSON.stringify({titul:document.title,stav:st,dialog:d,online:navigator.onLine})})()`)); }
    async shot(file) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(r.data, 'base64')); return file; }
    offline(on) { return this.send('Network.emulateNetworkConditions', { offline: !!on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); }
    async size(w, h) { return w ? this.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }) : this.send('Emulation.clearDeviceMetricsOverride'); }
    async reload(w = 5000) { this.send('Page.reload').catch(() => {}); await sleep(w); }
    async hub() { if (!(await this.ev(`(()=>{const h=[...document.querySelectorAll('.hub-seg-btn')].some(e=>e.getBoundingClientRect().width>0);return h})()`))) await this.click({ title: 'Projekty – úvodní stránka' }, { wait: 1500 }); }
    async login(who = this.name) {
      const a = JSON.parse(readFileSync(ACC, 'utf8'))[who]; if (!a) throw new Error('neznamy ucet ' + who);
      await this.click({ text: 'Přihlásit se', part: true }, { wait: 300 }); if (!(await this.waitFor(/Zapomenuté heslo/, 9000))) throw new Error(this.name + ': prihlasovaci dialog se neotevrel');
      await this.fill('input[type=email]', a.email); await this.fill('input[type=password]', a.password); await this.click({ css: 'button[type=submit]' }, { wait: 500 });
      for (let i = 0; i < 40; i++) { if (!(await this.ev(`!!document.querySelector('dialog[open]')`))) return 'přihlášen ' + who; await sleep(250); } return mask(await this.text());
    }
    /** Odhlaseni jde jen z otevreneho projektu (na uvodni strance je jmeno jen text). */
    async logout() { await this.click({ css: '#account', all: true }, { wait: 800 }); await this.click({ text: 'Odhlásit (', part: true, all: true }, { wait: 3000 }); }
  }
  return {
    mask,
    /** Starts the app of the account (A | B) when it does not run yet and attaches to its first window. */
    async user(name) {
      const a = APPS[name]; if (!a) throw new Error('jen ucty A a B');
      const s = app('start', a.w); console.log(name + ': ' + s);
      for (let i = 0; i < 60; i++) { const l = await pages(a.port).catch(() => []); if (l.length) { const u = await new User(name, a.port).attach(l[0]); users.add(u); for (let k = 0; k < 60; k++) { if (await u.ev(`document.readyState==='complete'&&/Projekty|Přihlásit/.test(document.body?.innerText||'')`).catch(() => false)) break; await sleep(250); } await sleep(500); return u; } await sleep(500); }
      throw new Error(name + ': aplikace nema okno');
    },
    /** Attaches to another window of the same app (label w-1 …), or to a new process after a restart. */
    async window(name, label = 'main') { const a = APPS[name]; for (let i = 0; i < 40; i++) { for (const t of await pages(a.port).catch(() => [])) { const u = await new User(name, a.port).attach(t).catch(() => null); if (!u) continue; if ((await u.ev(LABEL).catch(() => null)) === label) { users.add(u); return u; } u.ws.close(); } await sleep(300); } throw new Error(name + ': okno ' + label + ' neni'); },
    async done(code = 0) { clearTimeout(guard); for (const u of users) { try { u.ws.close(); } catch {} } process.exit(code); },
  };
}
