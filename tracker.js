/*
 * TT Speed – baldetectie en snelheidsberekening.
 *
 * BallDetector:  vindt de bal in een (verkleind) camerabeeld. Een pixel telt
 *                mee als hij balkleurig is (oranje of wit) én veranderd is
 *                t.o.v. het vorige frame. Die pixels worden gegroepeerd tot
 *                "blobs"; blobs die qua grootte en vorm niet bij een bal
 *                passen (handen, armen, shirts) vallen af. Een snelle bal
 *                wordt een veeg (bewegingsonscherpte): lang, maar zo smal als
 *                de bal zelf. Dat is toegestaan.
 * SpeedAnalyzer: zet balposities + tijdstempels om in snelheden (km/u) en
 *                deelt ze op in slagen (een slag eindigt wanneer de bal van
 *                richting wisselt of uit beeld verdwijnt).
 */
(function (global) {
  'use strict';

  const BALL_DIAMETER_M = 0.04;

  class BallDetector {
    constructor(options = {}) {
      this.color = options.color || 'orange';      // 'orange' | 'white'
      this.sensitivity = options.sensitivity || 5; // 1 (streng) .. 10 (ruim)
      this.width = 0;
      this.height = 0;
      this.prevLuma = null;
      this.prevBall = null;   // per pixel: was hij balkleurig in het vorige frame?
      this.lastBlobs = [];
      this.lastCandidates = [];
    }

    reset() {
      this.prevLuma = null;
      if (this.heat) this.heat.fill(0);
      this.history = [];
    }

    /** Is deze pixel balkleurig? */
    _isBallColor(r, g, b) {
      const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const s = this.sensitivity;
      if (this.color === 'white') {
        // Licht en kleurloos. Een vervaagde witte bal wordt grijs, dus de
        // drempel is laag; dat de bal lichter is dan wat er vóór lag, wordt
        // bij de bewegingstest gecontroleerd.
        return max > 150 - s * 5 && (max - min) < 22 + s * 5;
      }
      // Oranje: rood dominant, blauw laag. Huid is minder verzadigd en valt
      // daardoor (bij normale gevoeligheid) buiten de drempel.
      if (max !== r || max < 120 - s * 6) return false;
      const d = max - min;
      if (d / max < 0.62 - s * 0.03) return false;
      const hue = 60 * (g - b) / d; // 0° = rood, 60° = geel
      return hue >= 6 - s * 0.8 && hue <= 40 + s * 1.5;
    }

    /**
     * Verwerk één frame.
     * @param {ImageData} img verkleind frame
     * @param {{x:number,y:number}|null} predicted verwachte positie (frame-pixels)
     * @param {number|null} ballPx verwachte baldiameter in frame-pixels (uit kalibratie)
     * @returns {{x:number,y:number,size:number,length:number,width:number}|null}
     */
    detect(img, predicted, ballPx) {
      const { data, width, height } = img;
      const n = width * height;
      if (width !== this.width || height !== this.height || !this.mask) {
        this.width = width;
        this.height = height;
        this.mask = new Uint8Array(n);
        this.labels = new Int32Array(n);
        this.prevLuma = null;
        // Hittekaart in cellen van 4×4 px: hoe vaak er recent beweging was.
        this.gw = Math.ceil(width / 4);
        this.gh = Math.ceil(height / 4);
        this.heat = new Float32Array(this.gw * this.gh);
        this.history = [];
      }
      const luma = new Uint8Array(n);
      const ball = new Uint8Array(n);
      const mask = this.mask;
      const prevL = this.prevLuma, prevB = this.prevBall;
      const thr = 30 - this.sensitivity * 2;

      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const y = (r * 77 + g * 150 + b * 29) >> 8;
        luma[i] = y;
        const isBall = this._isBallColor(r, g, b) ? 1 : 0;
        ball[i] = isBall;
        let m = 0;
        if (isBall && prevL) {
          const dl = y - prevL[i];
          // Beweging: helderheid veranderd, of de pixel was vorig frame geen balkleur.
          // Een witte bal is altijd lichter dan de achtergrond die hij bedekt.
          if (this.color === 'white') { if (dl > thr + 6) m = 1; }
          else if (dl > thr || dl < -thr || !prevB[i]) m = 1;
        }
        mask[i] = m;
      }
      const first = !prevL;
      this.prevLuma = luma;
      this.prevBall = ball;
      if (first) return null;

      const blobs = this._findBlobs();
      this.lastBlobs = blobs;
      this._updateHeat();
      const candidates = blobs.filter(bl => this._plausible(bl, ballPx));
      this.lastCandidates = candidates;
      // Heel veel kandidaten = camera beweegt of het licht flikkert: niets vertrouwen.
      if (!candidates.length || candidates.length > 25) return null;

      let best = null;
      if (predicted) {
        let bestD = Infinity;
        for (const c of candidates) {
          const d = Math.hypot(c.x - predicted.x, c.y - predicted.y);
          if (d < bestD) { bestD = d; best = c; }
        }
        if (bestD > width * 0.35) best = null;
      }
      if (!best) {
        // Kies de blob die het meest op een bal lijkt (breedte ≈ baldiameter).
        const target = ballPx || 4;
        best = candidates.reduce((a, c) =>
          Math.abs(c.width - target) < Math.abs(a.width - target) ? c : a);
      }
      return { x: best.x, y: best.y, size: best.size, length: best.length, width: best.width };
    }

    /** Past deze blob qua grootte en vorm bij een (eventueel uitgesmeerde) bal? */
    _plausible(b, ballPx) {
      // Steeds terugkerende beweging op dezelfde plek (zwaaiende arm, batje,
      // flikkerend licht) is geen vliegende bal.
      if (b.heat > 0.9) return false;
      const area = this.width * this.height;
      if (!ballPx) {
        return b.size >= 2 && b.size <= area * 0.004 && b.width <= Math.max(4, this.width * 0.025);
      }
      const d = Math.max(1.5, ballPx);
      const ballArea = Math.PI * d * d / 4;
      const maxStreak = d * 18;                 // veeg tot ~70 cm bij 4 cm bal
      if (b.size < Math.max(2, ballArea * 0.25)) return false;
      if (b.size > ballArea * 2.5 + d * maxStreak * 0.9) return false;
      if (b.width > d * 2.2 + 1.5) return false; // te breed: hand, arm, shirt
      if (b.length > maxStreak + d * 2) return false;
      return true;
    }

    /** Connected-component labeling (8-buren) met vormmaten per blob. */
    _findBlobs() {
      const { width, height, mask, labels, heat, gw } = this;
      labels.fill(0);
      const blobs = [];
      const stack = [];
      let label = 0;
      for (let start = 0; start < mask.length; start++) {
        if (!mask[start] || labels[start]) continue;
        if (++label > 400) break; // te veel ruis
        let size = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sh = 0;
        stack.push(start);
        labels[start] = label;
        while (stack.length) {
          const i = stack.pop();
          const x = i % width, y = (i - x) / width;
          size++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
          sh += heat[(y >> 2) * gw + (x >> 2)];
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= width) continue;
              const j = yy * width + xx;
              if (mask[j] && !labels[j]) { labels[j] = label; stack.push(j); }
            }
          }
        }
        const mx = sx / size, my = sy / size;
        // Tweede momenten → lengte en breedte van de (eventueel uitgerekte) vorm.
        const cxx = sxx / size - mx * mx + 1 / 12, cyy = syy / size - my * my + 1 / 12, cxy = sxy / size - mx * my;
        const tr = cxx + cyy, det = cxx * cyy - cxy * cxy;
        const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
        const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
        blobs.push({
          x: mx + 0.5, y: my + 0.5, size,
          length: Math.sqrt(12 * l1),   // lengte van een gelijkwaardige rechthoek
          width: Math.sqrt(12 * l2),
          heat: sh / size,
        });
      }
      return blobs;
    }
  }

  /*
   * Hittekaart bijwerken. Het masker van dít frame telt pas over 3 frames mee,
   * zodat een bal die net langs vliegt (en zijn eigen veeg) zichzelf niet
   * uitsluit; alleen beweging die blijft terugkomen bouwt hitte op.
   */
  BallDetector.prototype._updateHeat = function () {
    const { mask, width, height, gw, gh, heat } = this;
    const cells = new Uint8Array(gw * gh);
    for (let y = 0, i = 0; y < height; y++) {
      const row = (y >> 2) * gw;
      for (let x = 0; x < width; x++, i++) if (mask[i]) cells[row + (x >> 2)] = 1;
    }
    this.history.push(cells);
    if (this.history.length > 3) {
      const old = this.history.shift();
      for (let c = 0; c < heat.length; c++) heat[c] = heat[c] * 0.9 + old[c];
    } else {
      for (let c = 0; c < heat.length; c++) heat[c] *= 0.9;
    }
  };

  /*
   * BallTracker: volgt alle kandidaten tegelijk als losse sporen en wijst
   * pas een spoor als "de bal" aan als het zich als een vliegende bal
   * gedraagt: snel, in één richting, zonder heen-en-weer te trillen. Zo kan
   * een zwaaiende arm of een batje de meting niet overnemen.
   * Werkt in meters en seconden.
   */
  class BallTracker {
    constructor(options = {}) {
      this.maxGap = options.maxGap || 0.2;         // s zonder update → spoor stopt
      this.maxSpeed = options.maxSpeed || 50;      // m/s (180 km/u)
      this.minSpeed = options.minSpeed || 1.5;     // m/s, langzamer is geen slag
      this.confirmAfter = options.confirmAfter || 3; // punten voordat een spoor telt
      this.reset();
    }

    reset() {
      this.tracks = [];
      this.active = null;
      this.nextId = 1;
    }

    _predict(tr, t) {
      const p = tr.points[tr.points.length - 1];
      if (!tr.v) return { x: p.x, y: p.y, r: this.maxSpeed * (t - p.t) };
      const dt = t - p.t;
      const speed = Math.hypot(tr.v.x, tr.v.y);
      // Ruimte voor stuit op de tafel en afremmen.
      return { x: p.x + tr.v.x * dt, y: p.y + tr.v.y * dt, r: 0.1 + 0.35 * speed * dt };
    }

    /** Lijkt dit spoor op een vliegende bal? */
    _isBallLike(tr) {
      const pts = tr.points;
      if (pts.length < this.confirmAfter) return false;
      let path = 0, sign = 0;
      for (let i = 1; i < pts.length; i++) {
        const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y, dt = pts[i].t - pts[i - 1].t;
        if (dt <= 0) return false;
        const sp = Math.hypot(dx, dy) / dt;
        if (sp < this.minSpeed || sp > this.maxSpeed) return false;
        const sx = Math.sign(dx);
        if (Math.abs(dx / dt) > 0.8) {
          if (sign && sx !== sign) return false;
          sign = sx;
        }
        path += Math.hypot(dx, dy);
      }
      const a = pts[0], b = pts[pts.length - 1];
      const net = Math.hypot(b.x - a.x, b.y - a.y);
      return sign !== 0 && net > 0.15 && net > 0.8 * path;
    }

    /**
     * @param {{x:number,y:number}[]} cands kandidaatposities (m) in dit frame
     * @param {number} t tijd (s)
     * @returns {{x:number,y:number,t:number}[]} nieuwe balposities om te verwerken (oud → nieuw)
     */
    step(cands, t) {
      // Verlopen sporen opruimen (en terugspoelen van een video opvangen).
      this.tracks = this.tracks.filter(tr => {
        const last = tr.points[tr.points.length - 1];
        return t - last.t <= this.maxGap && t > last.t;
      });
      if (this.active && !this.tracks.includes(this.active)) this.active = null;

      // Koppelen: beste (meest bevestigde) sporen kiezen eerst.
      const used = new Set();
      const order = [...this.tracks].sort((a, b) => (b === this.active) - (a === this.active) || b.points.length - a.points.length);
      for (const tr of order) {
        const p = this._predict(tr, t);
        let best = -1, bestD = Infinity;
        const prevPt = tr.points[tr.points.length - 1];
        const trSpeed = tr.v ? Math.hypot(tr.v.x, tr.v.y) : 0;
        cands.forEach((c, i) => {
          if (used.has(i)) return;
          const d = Math.hypot(c.x - p.x, c.y - p.y);
          if (d > p.r || d >= bestD) return;
          // De snelheid die deze koppeling inhoudt moet bij het spoor passen.
          if (trSpeed > this.minSpeed) {
            const sp = Math.hypot(c.x - prevPt.x, c.y - prevPt.y) / (t - prevPt.t);
            if (sp > trSpeed * 1.4 + 1 || sp < trSpeed * 0.5 - 1) return;
          }
          bestD = d; best = i;
        });
        if (best < 0) continue;
        used.add(best);
        const prev = tr.points[tr.points.length - 1];
        const c = cands[best], dt = t - prev.t;
        const v = { x: (c.x - prev.x) / dt, y: (c.y - prev.y) / dt };
        // Snelheid licht afvlakken voor de voorspelling.
        tr.v = tr.v ? { x: 0.6 * v.x + 0.4 * tr.v.x, y: 0.6 * v.y + 0.4 * tr.v.y } : v;
        tr.points.push({ x: c.x, y: c.y, t, track: tr.id });
        if (tr.points.length > 60) tr.points.shift();
        tr.updated = true;
      }
      cands.forEach((c, i) => {
        if (!used.has(i) && this.tracks.length < 40) {
          const id = this.nextId++;
          this.tracks.push({ id, points: [{ x: c.x, y: c.y, t, track: id }], v: null, updated: true });
        }
      });

      // Actief spoor: blijft actief zolang het bijgewerkt wordt; anders het
      // langste spoor dat op een bal lijkt.
      const out = [];
      if (this.active && this.active.updated) {
        out.push(this.active.points[this.active.points.length - 1]);
      } else {
        const ball = this.tracks.filter(tr => tr.updated && this._isBallLike(tr))
          .sort((a, b) => b.points.length - a.points.length)[0];
        if (ball) {
          this.active = ball;
          out.push(...ball.points); // achterstand meteen meegeven
        }
      }
      this.tracks.forEach(tr => { tr.updated = false; });
      return out;
    }
  }

  class SpeedAnalyzer {
    constructor(options = {}) {
      this.maxGap = options.maxGap || 0.25;        // s zonder bal → slag afsluiten
      this.maxSpeed = options.maxSpeed || 180;     // km/u, alles daarboven = meetfout
      this.minSamples = options.minSamples || 2;   // minimaal aantal metingen per slag
      this.minDistance = options.minDistance || 0.3; // m die de bal minstens aflegt
      this.reset();
    }

    reset() {
      this.last = null;       // laatste balpositie {x, y, t} in meters/seconden
      this.velocity = null;   // {vx, vy} in m/s
      this.current = [];      // snelheden (km/u) van de lopende slag
      this.distance = 0;      // afgelegde afstand van de lopende slag (m)
      this.start = null;      // eerste positie van de lopende slag
      this.recent = [];
      this.shots = [];
      this.currentSpeed = 0;
    }

    /**
     * @param {{x:number,y:number}|null} pos positie in meters (of null)
     * @param {number} t tijd in seconden
     * @returns {object|null} een afgeronde slag, als die er is
     */
    update(pos, t) {
      let finished = null;
      // Ander spoor van de tracker = ander object of nieuwe slag.
      const newTrack = pos && pos.track !== undefined && this.track !== undefined && pos.track !== this.track;
      if (pos && pos.track !== undefined) this.track = pos.track;

      if (this.last && (newTrack || t - this.last.t > this.maxGap || t < this.last.t)) {
        finished = this._finishShot();
        this.last = null;
        this.velocity = null;
      }
      if (!pos) return finished;

      if (this.last) {
        const dt = t - this.last.t;
        if (dt <= 0) return finished;
        const dx = pos.x - this.last.x, dy = pos.y - this.last.y;
        const vx = dx / dt, vy = dy / dt;
        const kmh = Math.hypot(vx, vy) * 3.6;

        if (kmh > this.maxSpeed) {
          // Onmogelijke sprong: waarschijnlijk iets anders gedetecteerd.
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
        if (!this.current.length) { this.start = this.last; this.pts = [this.last]; }
        this.current.push(kmh);
        this.pts.push({ x: pos.x, y: pos.y, t });
        this.distance += Math.hypot(dx, dy);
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
      const speeds = this.current, distance = this.distance, start = this.start, end = this.last;
      const points = this.pts || [];
      this.pts = [];
      this.current = [];
      this.distance = 0;
      this.start = null;
      this.recent = [];
      if (speeds.length < this.minSamples || distance < this.minDistance) return null;
      // De bal moet echt ergens heen gaan: heen-en-weer trillen op één plek telt niet.
      const net = start && end ? Math.hypot(end.x - start.x, end.y - start.y) : 0;
      if (net < this.minDistance || net < distance * 0.5) return null;
      const avg = speeds.reduce((a, b) => a + b, 0) / speeds.length;
      if (avg < 8) return null;
      // Piek = hoogste van de afgevlakte (mediaan-van-3) snelheden, zodat één
      // uitschieter de piek niet bepaalt.
      const smooth = speeds.map((_, i) => median(speeds.slice(Math.max(0, i - 1), i + 2)));
      const shot = {
        peak: Math.max(...smooth),
        avg,
        samples: speeds.length,
        distance,
        direction: this.velocity && this.velocity.vx < 0 ? 'links' : 'rechts',
        time: Date.now(),
        points,               // baan van de bal (m, beeldcoördinaten), voor plaatsing en hoogte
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

  /*
   * Plaatsing en hoogte van één slag, gezien vanaf de zijkant van de tafel.
   * table = { p1, p2 }: de twee tafeluiteinden op het tafelblad (m, beeldcoördinaten),
   * zoals bij het kalibreren aangetikt. Vanaf de zijkant zie je de lengte van de
   * tafel en de hoogte, niet hoe ver links/rechts de bal over de breedte gaat.
   * Geeft: stuitpunten (afstand tot het net, zone, helft), hoogte boven het net
   * en hoogste punt van de boog.
   */
  const NET_HEIGHT_M = 0.1525;
  const BALL_RADIUS_M = 0.02;

  function analyzeShot(points, table) {
    if (!points || points.length < 3 || !table) return null;
    const { p1, p2 } = table;
    const L = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (!(L > 0)) return null;
    const ux = (p2.x - p1.x) / L, uy = (p2.y - p1.y) / L;
    let nx = uy, ny = -ux;            // loodrecht op de tafel...
    if (ny > 0) { nx = -nx; ny = -ny; } // ...en naar boven (beeld-y loopt omlaag)
    const P = points.map(p => ({
      s: (p.x - p1.x) * ux + (p.y - p1.y) * uy,   // positie langs de tafel (0..L)
      h: (p.x - p1.x) * nx + (p.y - p1.y) * ny,   // hoogte van het balmidden boven het blad
      t: p.t,
    }));
    const half = L / 2;
    const towardsP2 = P[P.length - 1].s > P[0].s;
    const startSide = towardsP2 ? 1 : 2;          // helft waar de slag begint (1 = kant p1)

    // Stuit: laagste stuk van de baan dicht bij het blad (één punt, of twee
    // even lage punten rond het stuitmoment), met dalen ervoor en stijgen erna.
    const bounces = [];
    for (let i = 1; i < P.length - 1; i++) {
      const b = P[i];
      if (b.h > 0.16 || b.h > P[i - 1].h) continue;
      if (P[i + 1].h < b.h - 0.012) continue;      // daalt nog verder: stuit komt later
      let j = i;                                   // einde van een eventueel plateau
      while (j + 1 < P.length && Math.abs(P[j + 1].h - b.h) < 0.012 && j - i < 2) j++;
      if (j + 1 >= P.length) break;
      const before = Math.max(...P.slice(Math.max(0, i - 2), i).map(p => p.h));
      const after = Math.max(...P.slice(j + 1, j + 3).map(p => p.h));
      if (before - b.h < 0.01 || after - P[j].h < 0.01) continue;
      const lo = Math.min(...P.slice(i, j + 1).map(p => p.h));
      if (P.slice(i, j + 1).some(p => p.h > lo + 0.012)) continue;
      // Stuitmoment: waar de inkomende en uitgaande lijn de stuithoogte raken.
      const a = P[i - 1], c = P[j + 1];
      const vIn = (b.h - a.h) / (b.t - a.t), vOut = (c.h - P[j].h) / (c.t - P[j].t);
      let tb = (b.t + P[j].t) / 2;
      if (vIn < 0 && vOut > 0) {
        const tIn = b.t + (BALL_RADIUS_M - b.h) / vIn;
        const tOut = P[j].t + (BALL_RADIUS_M - P[j].h) / vOut;
        tb = Math.min(c.t, Math.max(a.t, (tIn + tOut) / 2));
      }
      const vs = (c.s - a.s) / (c.t - a.t);
      const sb = a.s + vs * (tb - a.t);
      const sideNum = sb < half ? 1 : 2;
      const fromNet = Math.abs(sb - half);
      const zone = fromNet < 0.5 ? 'kort' : fromNet > 1.0 ? 'lang' : 'halflang';
      bounces.push({ s: sb, fromNet, side: sideNum === startSide ? 'eigen' : 'over', zone, onTable: sb >= -0.02 && sb <= L + 0.02 });
      i = j + 1; // niet twee keer dezelfde stuit
    }

    // Hoogte boven het net: balonderkant t.o.v. de netrand bij het passeren.
    let net = null;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i];
      if ((a.s - half) * (b.s - half) <= 0 && a.s !== b.s) {
        const f = (half - a.s) / (b.s - a.s);
        const h = a.h + f * (b.h - a.h);
        net = { clearance: h - BALL_RADIUS_M - NET_HEIGHT_M };
        break;
      }
    }
    const maxHeight = Math.max(...P.map(p => p.h)) - BALL_RADIUS_M;
    const over = bounces.find(b => b.side === 'over' && b.onTable) || null;
    return { bounces, net, maxHeight, landing: over, startSide, length: L, path: P.map(p => ({ s: p.s, h: p.h })) };
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  const api = { BallDetector, BallTracker, SpeedAnalyzer, analyzeShot, median, BALL_DIAMETER_M, NET_HEIGHT_M };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(global, api);
})(typeof window !== 'undefined' ? window : globalThis);
