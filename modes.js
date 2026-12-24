/*
 * TT Speed – trainingsvormen.
 *
 * Een Training krijgt elke afgeronde slag (met snelheid en plaatsing uit
 * analyzeShot) en houdt de score bij. Alleen slagen die van de speler af
 * gaan tellen mee (instelbaar: speler staat links of rechts in beeld), zodat
 * terugballen van een partner of robot niet meetellen.
 */
(function (global) {
  'use strict';

  const ZONES = ['kort', 'halflang', 'lang'];

  const MODES = {
    free: {
      title: 'Vrij spelen',
      blurb: 'Speel zoals je wilt. Per slag zie je snelheid, waar de bal stuit en hoe hoog hij over het net gaat.',
      total: 0, unit: 'km/u', scoreLabel: 'Topsnelheid',
    },
    serve: {
      title: 'Service-training',
      blurb: '15 services. Een service is goed als de bal eerst op jouw helft stuit en daarna op de andere helft.',
      total: 15, unit: '% goed', scoreLabel: 'Goede services',
    },
    target: {
      title: 'Plaatsing',
      blurb: '20 ballen naar de gekozen zone op de andere helft: kort (vlak achter het net), halflang of lang (bij de achterlijn).',
      total: 20, unit: '% raak', scoreLabel: 'Raak',
    },
    speedtest: {
      title: 'Snelheidstest',
      blurb: '10 slagen zo hard als je kunt. Je score is het gemiddelde van je topsnelheden.',
      total: 10, unit: 'km/u', scoreLabel: 'Gemiddelde topsnelheid',
    },
    game: {
      title: 'Doelsnelheid',
      blurb: 'Sla precies de gevraagde snelheid. Binnen 3 km/u: 3 punten, binnen 6 km/u: 1 punt. 10 rondes.',
      total: 10, unit: 'punten', scoreLabel: 'Punten (max 30)',
    },
  };

  const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const zoneCount = list => {
    const c = { kort: 0, halflang: 0, lang: 0 };
    list.forEach(z => { if (z && c[z] !== undefined) c[z]++; });
    return c;
  };

  class Training {
    /**
     * @param {string} mode sleutel uit MODES
     * @param {{zone?:string, playerSide?:'links'|'rechts', rng?:function}} opts
     */
    constructor(mode, opts = {}) {
      if (!MODES[mode]) throw new Error('Onbekende training: ' + mode);
      this.mode = mode;
      this.def = MODES[mode];
      this.zone = ZONES.includes(opts.zone) ? opts.zone : 'lang';
      this.playerSide = opts.playerSide || 'links';
      this.rng = opts.rng || Math.random;
      this.entries = [];   // { peak, metrics, ok, points }
      this.started = Date.now();
      if (mode === 'game') this.goal = this._newGoal();
    }

    get total() { return this.def.total; }
    get done() { return this.total > 0 && this.entries.length >= this.total; }

    _newGoal() { return Math.round(25 + this.rng() * 30); }

    /** Gaat deze slag van de speler af? (direction = bewegingsrichting in beeld) */
    counts(shot) {
      if (this.mode === 'free') return true;
      return shot.direction === (this.playerSide === 'links' ? 'rechts' : 'links');
    }

    /**
     * Verwerk een slag. Geeft feedback terug of null als hij niet meetelt.
     * @returns {{ok:boolean|null, text:string, speak?:string}|null}
     */
    add(shot, m) {
      if (this.done || !this.counts(shot)) return null;
      const e = { peak: shot.peak, metrics: m, ok: null, points: 0 };
      let text = '', speak = '';
      const land = m && m.landing;

      if (this.mode === 'free') {
        text = `${Math.round(shot.peak)} km/u` + (land ? ` · ${land.zone}` : '') +
          (m && m.net ? ` · ${fmtNet(m.net.clearance)} over het net` : '');
        speak = String(Math.round(shot.peak));
      } else if (this.mode === 'serve') {
        const b = (m && m.bounces) || [];
        if (b.length >= 2 && b[0].side === 'eigen' && b[1].side === 'over' && b[1].onTable) {
          e.ok = true; e.zone = b[1].zone;
          text = `Goed! ${b[1].zone} op de andere helft`;
          speak = 'goed';
        } else {
          e.ok = false;
          text = !b.length ? 'Geen stuit gezien'
            : b[0].side !== 'eigen' ? 'Fout: eerst op je eigen helft laten stuiten'
            : 'Tweede stuit niet gezien: in het net of naast de tafel?';
          speak = 'fout';
        }
      } else if (this.mode === 'target') {
        e.zone = land ? land.zone : null;
        e.ok = !!land && land.zone === this.zone;
        text = e.ok ? `Raak: ${land.zone}` : land ? `Mis: ${land.zone} (doel: ${this.zone})` : 'Geen stuit op de andere helft gezien';
        speak = e.ok ? 'raak' : 'mis';
      } else if (this.mode === 'speedtest') {
        text = `${Math.round(shot.peak)} km/u`;
        speak = String(Math.round(shot.peak));
      } else if (this.mode === 'game') {
        const diff = Math.abs(shot.peak - this.goal);
        e.points = diff <= 3 ? 3 : diff <= 6 ? 1 : 0;
        e.ok = e.points > 0;
        e.goal = this.goal;
        text = `${Math.round(shot.peak)} km/u (doel ${this.goal}): ${e.points ? '+' + e.points + ' punt' + (e.points > 1 ? 'en' : '') : 'geen punten'}`;
        speak = e.points === 3 ? 'raak, drie punten' : e.points ? 'één punt' : 'mis';
        this.entries.push(e);
        if (!this.done) { this.goal = this._newGoal(); speak += `. Nu ${this.goal}`; }
        return { ok: e.ok, text, speak };
      }
      this.entries.push(e);
      return { ok: e.ok, text, speak };
    }

    /** Korte voortgangstekst voor de balk boven de knoppen. */
    progress() {
      const n = this.entries.length;
      const head = this.total ? `${n}/${this.total}` : `${n} slagen`;
      if (this.mode === 'target') return `${head} · doel: ${this.zone} · ${this.entries.filter(e => e.ok).length} raak`;
      if (this.mode === 'serve') return `${head} · ${this.entries.filter(e => e.ok).length} goed`;
      if (this.mode === 'game') return `${head} · ${this.entries.reduce((a, e) => a + e.points, 0)} punten · sla nu ${this.goal} km/u`;
      if (this.mode === 'speedtest') return `${head} · gem. ${Math.round(avg(this.entries.map(e => e.peak))) || '–'} km/u`;
      return head;
    }

    /** Eindresultaat: score (hoger = beter) en details. */
    result() {
      const es = this.entries;
      const peaks = es.map(e => e.peak);
      const nets = es.map(e => e.metrics && e.metrics.net && e.metrics.net.clearance).filter(v => typeof v === 'number');
      const r = {
        mode: this.mode, title: this.def.title, unit: this.def.unit, scoreLabel: this.def.scoreLabel,
        count: es.length, max: peaks.length ? Math.max(...peaks) : 0, avg: avg(peaks),
        netAvg: nets.length ? avg(nets) : null, details: [],
      };
      if (this.mode === 'free') {
        r.score = r.max;
        r.zones = zoneCount(es.map(e => e.metrics && e.metrics.landing && e.metrics.landing.zone));
      } else if (this.mode === 'serve') {
        const good = es.filter(e => e.ok);
        r.score = es.length ? Math.round(good.length / es.length * 100) : 0;
        r.zones = zoneCount(good.map(e => e.zone));
        r.details.push(`${good.length} van ${es.length} goed`);
        if (good.length) r.details.push(`gem. ${Math.round(avg(good.map(e => e.peak)))} km/u`);
      } else if (this.mode === 'target') {
        const hit = es.filter(e => e.ok).length;
        r.score = es.length ? Math.round(hit / es.length * 100) : 0;
        r.zones = zoneCount(es.map(e => e.zone));
        r.details.push(`${hit} van ${es.length} in zone ${this.zone}`);
        r.target = this.zone;
      } else if (this.mode === 'speedtest') {
        r.score = Math.round(r.avg * 10) / 10;
        r.details.push(`hoogste ${Math.round(r.max)} km/u`, `laagste ${Math.round(Math.min(...peaks))} km/u`);
      } else if (this.mode === 'game') {
        r.score = es.reduce((a, e) => a + e.points, 0);
        r.details.push(`${es.filter(e => e.points === 3).length}× precies raak`);
      }
      if (r.netAvg !== null) r.details.push(`gem. ${fmtNet(r.netAvg)} over het net`);
      return r;
    }
  }

  function fmtNet(m) {
    const cm = Math.round(m * 100);
    return (cm >= 0 ? '+' : '') + cm + ' cm';
  }

  const api = { MODES, ZONES, Training, fmtNet };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(global, api);
})(typeof window !== 'undefined' ? window : globalThis);
