// Test: telefoon draaien tijdens het meten.
// Vervangt de camera door een nagebootste camera die bij draaien van formaat
// wisselt (liggend 1280×720 ↔ staand 720×1280), met een bal van 40 km/u.
// Gebruik: node tests/e2e_rotate.js [map-voor-screenshots]
const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const shotsDir = process.argv[2];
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

// Scène per stand: tafel (in px) en de bal die heen en weer vliegt.
const SCENES = {
  landscape: { w: 1280, h: 720, x0: 140, x1: 1140, y: 470 },
  portrait: { w: 720, h: 1280, x0: 60, x1: 660, y: 760 },
};
const KMH = 40;

function fakeCamera({ scenes, kmh }) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  let mode = 'landscape';
  let streams = [];
  const size = () => { c.width = scenes[mode].w; c.height = scenes[mode].h; };
  size();
  const draw = now => {
    const s = scenes[mode], t = now / 1000;
    g.fillStyle = '#26282e'; g.fillRect(0, 0, s.w, s.h);
    g.fillStyle = '#2253d6'; g.fillRect(s.x0, s.y, s.x1 - s.x0, 14);
    g.fillStyle = '#e8ecf5'; g.fillRect(s.x0, s.y, s.x1 - s.x0, 3);
    const pxPerM = (s.x1 - s.x0) / 2.74, vx = kmh / 3.6 * pxPerM;
    const len = s.x1 - s.x0 - 40, period = len / vx + 0.4;  // 0,4 s pauze per slag
    const k = Math.floor(t / period), u = (t - k * period) / (len / vx);
    if (u <= 1) {
      const dir = k % 2 ? -1 : 1;
      const x = dir > 0 ? s.x0 + 20 + len * u : s.x1 - 20 - len * u;
      const y = s.y - 40 - 0.05 * pxPerM * Math.sin(Math.PI * u);
      g.fillStyle = '#ff6a1f'; g.beginPath(); g.arc(x, y, 0.02 * pxPerM, 0, 7); g.fill();
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  navigator.mediaDevices.getUserMedia = async () => {
    const st = c.captureStream(60);
    streams.push(st);
    return st;
  };
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'achter', label: 'Achtercamera' }];
  window.__rotate = m => { mode = m; size(); };
  window.__killCamera = () => { const tr = streams[streams.length - 1].getVideoTracks()[0]; tr.stop(); tr.dispatchEvent(new Event('ended')); };
}

(async () => {
  await new Promise(r => server.listen(0, r));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13 landscape'] });
  const page = await ctx.newPage();
  page.on('pageerror', e => { console.error('Pagina-fout:', e.message); process.exitCode = 1; });
  await page.addInitScript(fakeCamera, { scenes: SCENES, kmh: KMH });
  await page.goto(`http://localhost:${server.address().port}/`);

  const calibrate = async s => {
    const box = await page.locator('#overlay').boundingBox();
    const k = Math.min(box.width / s.w, box.height / s.h);
    const ox = box.x + (box.width - s.w * k) / 2, oy = box.y + (box.height - s.h * k) / 2;
    await page.mouse.click(ox + s.x0 * k, oy + s.y * k);
    await page.mouse.click(ox + s.x1 * k, oy + s.y * k);
  };
  const info = () => page.evaluate(() => {
    const { state, analyzer, proc } = window.ttspeed;
    return { calibrating: state.calibrating, calibrated: !!state.calibration, measuring: state.measuring,
      proc: `${proc.width}x${proc.height}`, video: `${document.querySelector('video').videoWidth}x${document.querySelector('video').videoHeight}`,
      shots: analyzer.shots.map(s => +s.avg.toFixed(1)), toast: document.getElementById('toast').textContent };
  });
  const check = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ ') + msg); if (!cond) process.exitCode = 1; };
  const goodSpeeds = arr => arr.length > 0 && arr.every(v => Math.abs(v - KMH) / KMH < 0.12);

  console.log('1. Liggend: camera starten, kalibreren, meten');
  await page.click('#btnCamera');
  await page.waitForFunction(() => document.querySelector('video').videoWidth === 1280);
  await page.click('#btnCalibrate');
  await calibrate(SCENES.landscape);
  await page.click('#btnMeasure');
  await page.waitForTimeout(5000);
  let i = await info();
  check(goodSpeeds(i.shots), `slagen gemeten op ±${KMH} km/u: ${JSON.stringify(i.shots)}`);
  if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'rot-1-liggend.png') });
  const n1 = i.shots.length;

  console.log('2. Telefoon rechtop draaien');
  await page.evaluate(() => window.__rotate('portrait'));
  await page.setViewportSize({ width: 390, height: 664 });
  await page.waitForFunction(() => document.querySelector('video').videoWidth === 720);
  await page.waitForTimeout(800);
  i = await info();
  check(i.video === '720x1280' && i.proc === '480x853', `nieuw beeldformaat overgenomen (video ${i.video}, analyse ${i.proc})`);
  check(i.calibrating && i.measuring, `vraagt om nieuwe kalibratie, meting blijft aan ("${i.toast}")`);
  if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'rot-2-staand-kalibreren.png') });
  await calibrate(SCENES.portrait);
  await page.waitForTimeout(5000);
  i = await info();
  const portraitShots = i.shots.slice(n1);
  check(goodSpeeds(portraitShots), `staand ook goed gemeten: ${JSON.stringify(portraitShots)}`);
  if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'rot-3-staand.png') });
  const n2 = i.shots.length;

  console.log('3. Terug naar liggend');
  await page.evaluate(() => window.__rotate('landscape'));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForFunction(() => document.querySelector('video').videoWidth === 1280);
  await page.waitForTimeout(800);
  i = await info();
  check(!i.calibrating && i.calibrated, `oude kalibratie automatisch terug ("${i.toast}")`);
  await page.waitForTimeout(4000);
  i = await info();
  check(goodSpeeds(i.shots.slice(n2)), `meten gaat direct door: ${JSON.stringify(i.shots.slice(n2))}`);
  const n3 = i.shots.length;

  console.log('4. Systeem stopt de camera (bijv. na app wisselen)');
  await page.evaluate(() => window.__killCamera());
  await page.waitForTimeout(1500);
  i = await info();
  check(i.measuring, 'camera automatisch herstart en meting loopt weer');
  await page.waitForTimeout(4000);
  i = await info();
  check(goodSpeeds(i.shots.slice(n3)), `na herstart weer slagen: ${JSON.stringify(i.shots.slice(n3))}`);

  console.log(process.exitCode ? 'MISLUKT ✘' : 'Alle draai-tests geslaagd ✔');
  await browser.close();
  server.close();
})();
