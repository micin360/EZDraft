// Content-Security-Policy of the web build (#115) – used by vite.config.ts, checked by tests/csp-test.ts.
import { createHash } from 'node:crypto';

/**
 * The web build's Content-Security-Policy (#115) as a meta tag: scripts only from the app (the inline
 * theme script by its hash) and Google sign-in, connections only to Firebase, Drive and Zotero's Web API
 * (#285, D-193 – the user's read-only key from this page's memory). Not in the
 * Tauri build – its CSP is the header from tauri.conf.json (stricter: no web sign-in, Drive through
 * the http plugin) – nor in `vite dev` (HMR). The browser hashes a script as parsed, with every line end as LF:
 * index.html checked out on Windows has CRLF (#657). `authDomain`: the sign-in frame (src/cloud/config.ts).
 */
export function webCsp(html: string, authDomain: string | null): string {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64')}'`);
  const photos = [3, 4, 5, 6].map((n) => `https://lh${n}.googleusercontent.com`).join(' ');
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval': compiling the app's own WebAssembly (the spelling checker, #303) – never JS eval.
    `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(' ')} https://apis.google.com`.replace(/ +/g, ' '),
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${photos}`,
    "font-src 'self'",
    "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://www.googleapis.com https://api.zotero.org",
    `frame-src ${authDomain ? `https://${authDomain}` : "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}
