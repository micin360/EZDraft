// Template for /browser – copy to the scratchpad, edit the steps, run FROM THE REPOSITORY ROOT:
//   EZDRAFT_DEV_PORT=$PORT node <scratchpad>/x.cjs
// (Playwright is a devDependency of the repository: resolved from the current folder.)
const path = require('path');
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }));
const port = Number(process.env.EZDRAFT_DEV_PORT);
if (!port) throw new Error('EZDRAFT_DEV_PORT chybí (node scripts/devport.mjs)');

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
  pg.on('pageerror', (e) => errs.push(String(e)));
  pg.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await pg.goto(`http://localhost:${port}/`);
  await pg.waitForTimeout(1500);
  await pg.click('text=Pokračovat v psaní'); // the sample project from the Hub
  // --- steps ---
  // await pg.click('#btn-view-beats');
  // console.log('state', await pg.$eval('.selector', (e) => e.textContent));
  await pg.screenshot({ path: path.join(__dirname, 'shot.png') });
  console.log('errors', errs);
  await b.close();
})();
