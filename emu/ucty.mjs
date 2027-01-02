// Made-up accounts A, B (and C) in the Auth emulator, with a verified e-mail. Passwords are random for this machine.
import { randomBytes } from 'node:crypto'; import { writeFileSync } from 'node:fs';
const API = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const post = async (url, body, admin) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(admin ? { authorization: 'Bearer owner' } : {}) }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(r.status + ' ' + JSON.stringify(j).slice(0, 300)); return j; };
const acc = {};
for (const [k, name] of [['A', 'Anna A'], ['B', 'Boris B'], ['C', 'Cyril C']]) {
  const a = { email: `${k.toLowerCase()}@example.com`, password: 'x' + randomBytes(9).toString('hex'), displayName: name };
  const u = await post(`${API}/accounts:signUp?key=demo-key`, { ...a, returnSecureToken: true });
  await post(`${API}/projects/demo-aidraft/accounts:update`, { localId: u.localId, emailVerified: true, displayName: name }, true);
  acc[k] = { ...a, uid: u.localId };
}
writeFileSync(process.argv[2], JSON.stringify(acc)); console.log('accounts: ' + Object.keys(acc).join(', '));
