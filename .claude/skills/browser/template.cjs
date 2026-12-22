// Template for /browser – copy to the scratchpad (never into the repository) and edit only the steps.
//   On GitHub (default): gh workflow run browser.yml --ref <branch> -F scenario=@<scratchpad>/s.cjs
//   Locally (fallback):  EZDRAFT_DEV_PORT=$PORT node <scratchpad>/s.cjs   – run FROM THE REPOSITORY ROOT
// Playwright is a devDependency of the repository: resolved from the current folder.
// EZDRAFT_OUT: folder of the screenshots (the workflow sets it, its artifact); locally the script's folder.
// Exit code 1 when the page reported an error (pageerror, console.error) or a step failed.
const fs = require('fs');
const path = require('path');
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }));
const port = Number(process.env.EZDRAFT_DEV_PORT);
if (!port) throw new Error('EZDRAFT_DEV_PORT chybí (node scripts/devport.mjs)');
const out = process.env.EZDRAFT_OUT || __dirname;
fs.mkdirSync(out, { recursive: true });

/** Playwright's Chromium (npm run browser:install), else the installed Chrome or Edge – never a download here. */
async function launch() {
  for (const opts of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch(opts);
    } catch {
      /* the next one */
    }
  }
  throw new Error('Žádný prohlížeč: npm run browser:install (Chromium pro Playwright), nebo nainstalujte Chrome / Edge.');
}

(async () => {
  const b = await launch();
  const pg = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  pg.on('pageerror', (e) => errs.push(`pageerror: ${e}`));
  pg.on('console', (m) => m.type() === 'error' && errs.push(`console.error: ${m.text()}`));
  /** A screenshot into the output folder (name without .png). For the user: deviceScaleFactor: 2 in newPage. */
  const shot = (name) => pg.screenshot({ path: path.join(out, `${name}.png`) });
  try {
    await pg.goto(`http://localhost:${port}/`);
    await pg.click('text=Pokračovat v psaní'); // the sample project from the Hub
    // --- steps ---
    // await pg.click('#btn-view-beats');
    // console.log('state', await pg.$eval('.selector', (e) => e.textContent));
    await shot('shot');
  } catch (e) {
    errs.push(`step failed: ${e && e.stack ? e.stack : e}`);
    await shot('failure').catch(() => {});
  }
  console.log('errors', errs.length ? errs : 'none');
  if (errs.length) process.exitCode = 1;
  await b.close();
})();
