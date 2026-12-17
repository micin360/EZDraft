import { defineConfig, loadEnv, type Plugin } from 'vite';
import { webCsp } from './webcsp';

// TAURI_DEV_HOST is set by `tauri ios dev` / `tauri android dev` so the device can reach the dev server.
const host = process.env.TAURI_DEV_HOST;
// EZDRAFT_DEV_PORT: another port for the dev server (several worktrees side by side, the /browser skill –
// `node scripts/devport.mjs` picks a free one). Unset: 1420, the port Tauri's devUrl expects.
const devPort = Number(process.env.EZDRAFT_DEV_PORT);
const port = Number.isInteger(devPort) && devPort >= 1024 && devPort <= 65535 ? devPort : 1420;

/** The web build's CSP as a meta tag (webcsp.ts); not in the Tauri build (its header CSP) nor in `vite dev` (HMR). */
function cspPlugin(): Plugin {
  let authDomain: string | null = null;
  return {
    name: 'aidraft-web-csp',
    apply: (_config, env) => env.command === 'build' && !process.env.TAURI_ENV_PLATFORM,
    configResolved(c) {
      const env = loadEnv(c.mode, c.envDir ?? process.cwd(), 'VITE_FIREBASE_');
      const d = env.VITE_FIREBASE_AUTH_DOMAIN || (env.VITE_FIREBASE_PROJECT_ID ? `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com` : '');
      authDomain = /^[a-z0-9.-]+$/i.test(d) ? d : null;
    },
    transformIndexHtml: {
      order: 'post',
      handler: (html) => {
        const at = '<meta charset="UTF-8" />';
        // Never a web build without its CSP (the head of index.html changed): the build fails instead.
        if (!html.includes(at)) throw new Error('index.html: <meta charset="UTF-8" /> nenalezeno – CSP by chyběla');
        return html.replace(at, `${at}\n    <meta http-equiv="Content-Security-Policy" content="${webCsp(html, authDomain)}" />`);
      },
    },
  };
}

export default defineConfig({
  plugins: [cspPlugin()],
  clearScreen: false,
  server: {
    port,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    // WebView2 (Windows) is Chromium based, WKWebView (macOS / iPadOS) is Safari based.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari15',
    minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
