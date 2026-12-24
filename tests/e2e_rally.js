// Meet een rally-video (tests/make_rally.py) in de app en vergelijkt per slag
// snelheid, stuitpunten, zone en hoogte boven het net met de echte waarden.
// Gebruik: node tests/e2e_rally.js pad/naar/rally.webm [screenshot.png]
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 1300 } });
  page.on('pageerror', e => { console.error('Pagina-fout:', e.message); process.exitCode = 1; });
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.setInputFiles('#fileInput', video);
  await page.waitForFunction(() => document.querySelector('video').videoWidth > 0);
  await page.click('#btnCalibrate');
  const box = await page.locator('#overlay').boundingBox();
  const s = Math.min(box.width / 1280, box.height / 720);
  const ox = box.x + (box.width - 1280 * s) / 2, oy = box.y + (box.height - 720 * s) / 2;
  await page.mouse.click(ox + 140 * s, oy + 470 * s);
  await page.mouse.click(ox + 1140 * s, oy + 470 * s);
  await page.click('#btnMeasure');
  await page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 120000 });
  await page.waitForTimeout(300);
  if (process.argv[3]) await page.screenshot({ path: process.argv[3], fullPage: true });

  const shots = await page.evaluate(() => window.ttspeed.analyzer.shots.map(s => ({
    avg: s.avg, n: s.samples,
    bounces: s.metrics ? s.metrics.bounces.filter(b => b.onTable).map(b => ({ s: b.s, zone: b.zone, side: b.side })) : [],
    net: s.metrics && s.metrics.net ? s.metrics.net.clearance : null,
  })));
  console.log(`${path.basename(video)} (${truth.fps} fps)`);
  let ok = shots.length === truth.shots.length;
  truth.shots.forEach((want, i) => {
    const got = shots[i];
    if (!got) { console.log(`  ${want.kind}: niet gemeten`); ok = false; return; }
    const errs = [];
    const vErr = (got.avg - want.speed) / want.speed * 100;
    if (Math.abs(vErr) > 10) errs.push('snelheid');
    if (got.bounces.length !== want.bounces.length) errs.push('aantal stuiten');
    want.bounces.forEach((b, j) => {
      const g = got.bounces[j];
      if (!g || Math.abs(g.s - b) > 0.12) errs.push(`stuit ${j + 1} positie`);
      if (!g || g.zone !== want.zones[j]) errs.push(`stuit ${j + 1} zone`);
    });
    if (got.net === null || Math.abs(got.net - want.net) > 0.03) errs.push('net');
    if (errs.length) ok = false;
    const bs = got.bounces.map((g, j) => `${g.s.toFixed(2)} m ${g.zone} (echt ${want.bounces[j] !== undefined ? want.bounces[j].toFixed(2) + ' ' + want.zones[j] : '–'})`).join(', ');
    console.log(`  ${errs.length ? '✘' : '✔'} ${want.kind}: ${got.avg.toFixed(1)} km/u (echt ${want.speed}) · stuit ${bs || 'geen'} · net ${got.net === null ? '–' : '+' + (got.net * 100).toFixed(1) + ' cm'} (echt +${(want.net * 100).toFixed(1)})${errs.length ? ' · fout: ' + errs.join(', ') : ''}`);
  });
  if (shots.length !== truth.shots.length) console.log(`  aantal slagen ${shots.length}, verwacht ${truth.shots.length}`);
  console.log(ok ? '  ✔ geslaagd' : '  ✘ MISLUKT');
  if (!ok) process.exitCode = 1;
  await browser.close();
  server.close();
})();
