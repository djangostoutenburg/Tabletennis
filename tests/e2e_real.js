// Meet een realistische testvideo (tests/make_realistic.py) in de app en vergelijkt
// de gemeten snelheid per slag met de echte snelheid.
// Gebruik: node tests/e2e_real.js pad/naar/video.webm [screenshot.png]
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const video = process.argv[2];
const truth = JSON.parse(fs.readFileSync(video.replace(/\.[^.]+$/, '.json'), 'utf8'));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const f = path.join(root, u === '/' ? 'index.html' : u);
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    res.end(buf);
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
  page.on('pageerror', e => { console.error('Pagina-fout:', e.message); process.exitCode = 1; });
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.evaluate(c => {
    document.getElementById('settingsPanel').open = true;
    const sel = document.getElementById('setColor');
    sel.value = c === 'wit' ? 'white' : 'orange';
    sel.dispatchEvent(new Event('change'));
  }, truth.color);

  await page.setInputFiles('#fileInput', video);
  await page.waitForFunction(() => document.querySelector('video').videoWidth > 0);
  await page.click('#btnCalibrate');
  const box = await page.locator('#overlay').boundingBox();
  const s = Math.min(box.width / 1280, box.height / 720);
  const ox = box.x + (box.width - 1280 * s) / 2, oy = box.y + (box.height - 720 * s) / 2;
  await page.mouse.click(ox + 140 * s, oy + 471 * s);
  await page.mouse.click(ox + 1140 * s, oy + 471 * s);
  await page.click('#btnMeasure');
  await page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 120000 });
  await page.waitForTimeout(300);
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] });

  const shots = await page.evaluate(() => window.ttspeed.analyzer.shots.map(s => ({ avg: s.avg, peak: s.peak, n: s.samples })));
  const rate = await page.evaluate(() => document.querySelector('video').playbackRate);
  console.log(`${path.basename(video)} (${truth.fps} fps, ${truth.color}), afspeelsnelheid eind: ${rate}×`);
  let ok = shots.length === truth.speeds.length;
  truth.speeds.forEach((want, i) => {
    const got = shots[i];
    const err = got ? (got.avg - want) / want * 100 : NaN;
    if (!(Math.abs(err) <= 10)) ok = false;
    console.log(`  slag ${i + 1}: echt ${want.toFixed(1)} km/u · gemeten ${got ? got.avg.toFixed(1) : '–'} (piek ${got ? got.peak.toFixed(1) : '–'}, ${got ? got.n : 0} metingen) · fout ${isNaN(err) ? '–' : err.toFixed(1) + '%'}`);
  });
  if (shots.length !== truth.speeds.length) console.log(`  aantal slagen: ${shots.length}, verwacht ${truth.speeds.length}`);
  console.log(ok ? '  ✔ geslaagd (fout ≤ 10%)' : '  ✘ MISLUKT');
  if (!ok) process.exitCode = 1;
  await browser.close();
  server.close();
})();
