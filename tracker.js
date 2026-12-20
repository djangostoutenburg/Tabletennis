/*
 * TT Speed – baldetectie en snelheidsberekening.
 *
 * BallDetector:  vindt de bal in een (verkleind) camerabeeld door kleur
 *                (oranje of wit) te combineren met beweging t.o.v. het
 *                vorige frame, en kiest daarna de beste "blob".
 * SpeedAnalyzer: zet balposities + tijdstempels om in snelheden (km/u) en
 *                deelt ze op in slagen (een slag eindigt wanneer de bal van
 *                richting wisselt of uit beeld verdwijnt).
 */
(function (global) {
  'use strict';

  class BallDetector {
    constructor(options = {}) {
      this.color = options.color || 'orange';   // 'orange' | 'white'
      this.sensitivity = options.sensitivity || 5; // 1 (streng) .. 10 (ruim)
      this.prevLuma = null;
      this.mask = null;
      this.labels = null;
      this.width = 0;
      this.height = 0;
      this.lastBlobs = [];
    }

    reset() {
      this.prevLuma = null;
      this.prevRGB = null;
    }

    /** Is deze pixel balkleurig? */
    _isBallColor(r, g, b) {
      const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const s = this.sensitivity;
      if (this.color === 'white') {
        // Helder en weinig verzadigd.
        return max > 200 - s * 6 && (max - min) < 30 + s * 4;
      }
      // Oranje: rood dominant, groen middelmatig, blauw laag.
      if (max !== r || max < 130 - s * 5) return false;
      const sat = (max - min) / max;
      if (sat < 0.55 - s * 0.03) return false;
      // Tint grofweg tussen 8° en 45°.
      const hue = 60 * (g - b) / (max - min);
      return hue >= 8 - s && hue <= 42 + s * 1.5;
    }

    /**
     * Verwerk één frame.
     * @param {ImageData} img verkleind frame
     * @returns {{x:number,y:number,size:number}|null} positie in frame-pixels
     */
    detect(img, predicted) {
      const { data, width, height } = img;
      const n = width * height;
      if (width !== this.width || height !== this.height || !this.mask) {
        this.width = width;
        this.height = height;
        this.mask = new Uint8Array(n);
        this.labels = new Int32Array(n);
        this.prevLuma = null;
        this.prevRGB = null;
      }
      const luma = new Uint8Array(n);
      const mask = this.mask;
      const prev = this.prevLuma;
      const motionThreshold = 34 - this.sensitivity * 2.5;

      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const y = (r * 77 + g * 150 + b * 29) >> 8;
        luma[i] = y;
        let m = 0;
        if (prev && this._isBallColor(r, g, b)) {
          const d = y - prev[i];
          // Oranje bal op donkere achtergrond geeft ook een kleurverschil,
          // dus naast helderheid ook een kleine marge toestaan.
          if (d > motionThreshold || d < -motionThreshold || this._colorChanged(i, r, g, b)) m = 1;
        }
        mask[i] = m;
      }
      this.prevRGB = this._storeRGB(data, n);
      this.prevLuma = luma;
      if (!prev) return null;

      const blobs = this._findBlobs();
      this.lastBlobs = blobs;
      if (!blobs.length) return null;

      // Bal is klein: filter op grootte (relatief aan framegrootte).
      const area = width * height;
      const minSize = 2;
      const maxSize = area * 0.01;
      const candidates = blobs.filter(b => b.size >= minSize && b.size <= maxSize);
      if (!candidates.length) return null;

      let best = null;
      if (predicted) {
        let bestD = Infinity;
        for (const b of candidates) {
          const d = Math.hypot(b.x - predicted.x, b.y - predicted.y);
          if (d < bestD) { bestD = d; best = b; }
        }
        // Te ver van de verwachte positie? Dan liever de grootste blob.
        if (bestD > width * 0.35) best = null;
      }
      if (!best) {
        best = candidates.reduce((a, b) => (b.size > a.size ? b : a));
      }
      return { x: best.x, y: best.y, size: best.size };
    }

    _storeRGB(data, n) {
      // Twee buffers afwisselend gebruiken: één is "vorig frame", de ander
      // wordt gevuld met het huidige frame.
      if (!this._bufA || this._bufA.length !== n * 3) {
        this._bufA = new Uint8Array(n * 3);
        this._bufB = new Uint8Array(n * 3);
      }
      const buf = this.prevRGB === this._bufA ? this._bufB : this._bufA;
      for (let i = 0, p = 0, q = 0; i < n; i++, p += 4, q += 3) {
        buf[q] = data[p]; buf[q + 1] = data[p + 1]; buf[q + 2] = data[p + 2];
      }
      return buf;
    }

    /** Was deze pixel in het vorige frame duidelijk geen balkleur? */
    _colorChanged(i, r, g, b) {
      const prev = this.prevRGB;
      if (!prev) return false;
      const q = i * 3;
      return !this._isBallColor(prev[q], prev[q + 1], prev[q + 2]) &&
        (Math.abs(r - prev[q]) + Math.abs(g - prev[q + 1]) + Math.abs(b - prev[q + 2])) > 60;
    }

    /** Connected-component labeling (4-buren) op het masker. */
    _findBlobs() {
      const { width, height, mask, labels } = this;
      labels.fill(0);
      const blobs = [];
      const stack = [];
      let label = 0;
      for (let start = 0; start < mask.length; start++) {
        if (!mask[start] || labels[start]) continue;
        label++;
        if (label > 500) break; // te veel ruis, stop
        let size = 0, sx = 0, sy = 0;
        stack.push(start);
        labels[start] = label;
        while (stack.length) {
          const i = stack.pop();
          const x = i % width, y = (i - x) / width;
          size++; sx += x; sy += y;
          if (x > 0 && mask[i - 1] && !labels[i - 1]) { labels[i - 1] = label; stack.push(i - 1); }
          if (x < width - 1 && mask[i + 1] && !labels[i + 1]) { labels[i + 1] = label; stack.push(i + 1); }
          if (y > 0 && mask[i - width] && !labels[i - width]) { labels[i - width] = label; stack.push(i - width); }
          if (y < height - 1 && mask[i + width] && !labels[i + width]) { labels[i + width] = label; stack.push(i + width); }
        }
        blobs.push({ x: sx / size + 0.5, y: sy / size + 0.5, size });
      }
      return blobs;
    }
  }

  class SpeedAnalyzer {
    constructor(options = {}) {
      this.maxGap = options.maxGap || 0.25;        // s zonder bal → slag afsluiten
      this.maxSpeed = options.maxSpeed || 180;     // km/u, alles daarboven = meetfout
      this.minSamples = options.minSamples || 2;   // minimaal aantal metingen per slag
      this.reset();
    }

    reset() {
      this.last = null;       // laatste balpositie {x, y, t} in meters/seconden
      this.velocity = null;   // {vx, vy} in m/s
      this.current = [];      // snelheden (km/u) van de lopende slag
      this.recent = [];       // laatste snelheden, voor een rustige weergave
      this.shots = [];
      this.trail = [];
      this.currentSpeed = 0;
    }

    /**
     * @param {{x:number,y:number}|null} pos positie in meters (of null)
     * @param {number} t tijd in seconden
     * @returns {object|null} een afgeronde slag, als die er is
     */
    update(pos, t) {
      let finished = null;

      if (this.last && t - this.last.t > this.maxGap) {
        finished = this._finishShot();
        this.last = null;
        this.velocity = null;
      }

      if (!pos) return finished;

      if (this.last) {
        const dt = t - this.last.t;
        if (dt <= 0) return finished;
        const vx = (pos.x - this.last.x) / dt;
        const vy = (pos.y - this.last.y) / dt;
        const kmh = Math.hypot(vx, vy) * 3.6;

        if (kmh > this.maxSpeed) {
          // Onmogelijke sprong: waarschijnlijk iets anders gedetecteerd.
          // Begin opnieuw vanaf deze positie.
          finished = finished || this._finishShot();
          this.last = { x: pos.x, y: pos.y, t };
          this.velocity = null;
          return finished;
        }

        // Richtingwissel in x (de bal wordt teruggeslagen) → nieuwe slag.
        if (this.velocity && Math.sign(vx) !== Math.sign(this.velocity.vx) &&
            Math.abs(vx) > 1 && Math.abs(this.velocity.vx) > 1) {
          finished = finished || this._finishShot();
        }

        this.velocity = { vx, vy };
        this.current.push(kmh);
        this.recent.push(kmh);
        if (this.recent.length > 3) this.recent.shift();
        this.currentSpeed = median(this.recent);
      }
      this.last = { x: pos.x, y: pos.y, t };
      return finished;
    }

    /** Verwachte positie op tijd t (in meters), voor de detector. */
    predict(t) {
      if (!this.last) return null;
      if (!this.velocity) return { x: this.last.x, y: this.last.y };
      const dt = t - this.last.t;
      return { x: this.last.x + this.velocity.vx * dt, y: this.last.y + this.velocity.vy * dt };
    }

    _finishShot() {
      const speeds = this.current;
      this.current = [];
      this.recent = [];
      if (speeds.length < this.minSamples) return null;
      // Piek = hoogste van de afgevlakte (mediaan-van-3) snelheden, zodat één
      // uitschieter de piek niet bepaalt.
      const smooth = [];
      for (let i = 0; i < speeds.length; i++) {
        smooth.push(median(speeds.slice(Math.max(0, i - 1), i + 2)));
      }
      const shot = {
        peak: Math.max(...smooth),
        avg: speeds.reduce((a, b) => a + b, 0) / speeds.length,
        samples: speeds.length,
        direction: this.velocity && this.velocity.vx < 0 ? 'links' : 'rechts',
        time: Date.now(),
      };
      this.shots.push(shot);
      return shot;
    }

    /** Sluit een eventuele lopende slag af (bijv. bij stoppen). */
    flush() {
      return this._finishShot();
    }

    stats() {
      const peaks = this.shots.map(s => s.peak);
      return {
        count: peaks.length,
        max: peaks.length ? Math.max(...peaks) : 0,
        avg: peaks.length ? peaks.reduce((a, b) => a + b, 0) / peaks.length : 0,
      };
    }
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  const api = { BallDetector, SpeedAnalyzer, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(global, api);
})(typeof window !== 'undefined' ? window : globalThis);
