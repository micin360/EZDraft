// Template for /browser – copy to the scratchpad, edit the steps, run with `node <file>.cjs`.
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  pg.on('pageerror', (e) => errs.push(String(e)));
  pg.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await pg.goto('http://localhost:5179/');
  await pg.waitForTimeout(1500);
  await pg.click('text=Pokračovat v psaní'); // the sample project from the Hub
  // --- steps ---
  // await pg.click('#btn-view-beats');
  // console.log('state', await pg.$eval('.selector', (e) => e.textContent));
  await pg.screenshot({ path: path.join(__dirname, 'shot.png') });
  console.log('errors', errs);
  await b.close();
})();
