// End-to-end test: speelt een testvideo af in de app en controleert de gemeten snelheden.
// Gebruik: node tests/e2e.js pad/naar/test.webm [screenshot.png]
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const f = path.join(root, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : req.url.split('?')[0]);
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    res.end(buf);
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
  page.on('pageerror', e => { console.error('Pagina-fout:', e.message); process.exitCode = 1; });
  await page.goto(url);

  await page.setInputFiles('#fileInput', process.argv[2]);
  await page.waitForFunction(() => document.querySelector('video').videoWidth > 0);

  // Kalibreren: klik op tafelranden (videopixels 140 en 1140 op y=430).
  await page.click('#btnCalibrate');
  const box = await page.locator('#overlay').boundingBox();
  const s = Math.min(box.width / 1280, box.height / 720);
  const ox = box.x + (box.width - 1280 * s) / 2, oy = box.y + (box.height - 720 * s) / 2;
  await page.mouse.click(ox + 140 * s, oy + 430 * s);
  await page.mouse.click(ox + 1140 * s, oy + 430 * s);

  await page.evaluate(() => { document.getElementById('settingsPanel').open = true; });
  await page.selectOption('#setPlayback', '0.25'); // langzaam afspelen zodat elk frame verwerkt wordt
  await page.click('#btnMeasure');
  await page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 60000 });
  await page.waitForTimeout(300);

  const shots = await page.evaluate(() => window.ttspeed.analyzer.shots.map(s => ({ peak: +s.peak.toFixed(1), avg: +s.avg.toFixed(1), n: s.samples, dir: s.direction })));
  console.log('Slagen:', shots);
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] });

  const ok = shots.length === 2 &&
    Math.abs(shots[0].avg - 23.7) < 2.5 && shots[0].peak < 30 && shots[0].dir === 'rechts' &&
    Math.abs(shots[1].avg - 14.8) < 2.0 && shots[1].dir === 'links';
  console.log(ok ? 'E2E geslaagd ✔ (verwacht ≈23,7 en ≈14,8 km/u)' : 'E2E MISLUKT ✘');
  if (!ok) process.exitCode = 1;
  await browser.close();
  server.close();
})();
