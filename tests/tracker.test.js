// Run: node tests/tracker.test.js
const assert = require('assert');
const { BallDetector, SpeedAnalyzer } = require('../tracker.js');

function frame(w, h, ball) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = 20; data[i * 4 + 1] = 40; data[i * 4 + 2] = 90; data[i * 4 + 3] = 255; }
  if (ball) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if ((x - ball.x) ** 2 + (y - ball.y) ** 2 <= ball.r ** 2) {
        const p = (y * w + x) * 4; data[p] = 255; data[p + 1] = 130; data[p + 2] = 20;
      }
    }
  }
  return { data, width: w, height: h };
}

// 1. Detector vindt een bewegende oranje bal
{
  const d = new BallDetector({ color: 'orange' });
  assert.strictEqual(d.detect(frame(320, 180, { x: 50, y: 90, r: 3 })), null, 'eerste frame heeft geen referentie');
  const r = d.detect(frame(320, 180, { x: 60, y: 90, r: 3 }));
  assert.ok(r, 'bal gevonden');
  assert.ok(Math.abs(r.x - 60.5) < 1.5 && Math.abs(r.y - 90.5) < 1.5, `positie klopt (${r.x}, ${r.y})`);
  // Een stilstaande bal wordt genegeerd (geen beweging).
  assert.strictEqual(d.detect(frame(320, 180, { x: 60, y: 90, r: 3 })), null, 'stilstaande bal genegeerd');
}

// 2. SpeedAnalyzer: 10 m/s = 36 km/u, richtingwissel = nieuwe slag
{
  const a = new SpeedAnalyzer();
  let shots = [];
  let t = 0, x = 0;
  for (let i = 0; i < 10; i++) { const s = a.update({ x, y: 0 }, t); if (s) shots.push(s); x += 10 / 60; t += 1 / 60; }
  for (let i = 0; i < 10; i++) { const s = a.update({ x, y: 0 }, t); if (s) shots.push(s); x -= 5 / 60; t += 1 / 60; }
  const last = a.update(null, t + 1); if (last) shots.push(last);
  assert.strictEqual(shots.length, 2, 'twee slagen');
  assert.ok(Math.abs(shots[0].peak - 36) < 0.5, `slag 1 ≈ 36 km/u (${shots[0].peak})`);
  assert.ok(Math.abs(shots[1].peak - 18) < 0.5, `slag 2 ≈ 18 km/u (${shots[1].peak})`);
  assert.strictEqual(a.stats().count, 2);
}

// 3. Onmogelijke sprongen worden genegeerd
{
  const a = new SpeedAnalyzer();
  a.update({ x: 0, y: 0 }, 0);
  a.update({ x: 0.1, y: 0 }, 1 / 60);
  a.update({ x: 50, y: 0 }, 2 / 60); // 10.000+ km/u
  assert.ok(a.current.length === 0 || Math.max(...a.current) < 180, 'uitschieter niet meegeteld');
}

console.log('Alle tests geslaagd ✔');
