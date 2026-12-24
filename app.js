/* TT Speed – app-logica: bron (camera/video/demo), kalibratie, meetlus en weergave. */
{
  const PROC_WIDTH = 480;   // breedte van het verkleinde analysebeeld
  const GAUGE_MAX = 120;    // km/u aan het einde van de meter-ring

  const $ = id => document.getElementById(id);
  const video = $('video');
  const overlay = $('overlay');
  const octx = overlay.getContext('2d');
  const proc = document.createElement('canvas');
  const pctx = proc.getContext('2d', { willReadFrequently: true });

  const ui = {};
  ['status', 'placeholder', 'stage', 'hudSpeed', 'hudLabel', 'calibHint', 'gaugeFill', 'gaugePeak',
   'btnCamera', 'fileInput', 'btnDemo', 'btnCalibrate', 'btnMeasure', 'btnReset', 'measureIcon', 'measureText',
   'statMax', 'statAvg', 'statShots', 'shotList', 'sessionList', 'calibInfo', 'toast',
   'setColor', 'setDistance', 'setSensitivity', 'setSlowmo', 'setPlayback', 'setDebug', 'setCamera', 'setSpeak'].forEach(id => { ui[id] = $(id); });

  const detector = new BallDetector();
  const analyzer = new SpeedAnalyzer();
  const tracker = new BallTracker();

  const state = {
    source: null,        // 'camera' | 'file' | 'demo'
    stream: null,
    demo: null,
    measuring: false,
    calibrating: false,
    calibPoints: [],
    calibration: null,   // { p1, p2, distanceCm, videoW, videoH }
    trail: [],
    lastFrameTime: null,
    clock: null,         // tijdbron voor live beeld: 'capture' | 'media' | 'now'
    lastMedia: null,
    minDelta: Infinity,  // kortste tijd tussen twee videoframes (= echte framerate)
    drops: [],
    wakeLock: null,
    lastSpoken: 0,
    loopActive: false,
    lastSpeedAt: 0,
    savedCount: 0,
    sessionPeak: 0,
  };

  /* ---------- Opslag (kan ontbreken in sommige browsers) ---------- */

  const SETTINGS_KEY = 'ttspeed.settings';
  const CALIB_KEY = 'ttspeed.calibration';
  const SESSIONS_KEY = 'ttspeed.sessions';
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* negeren */ } },
  };

  function loadSettings() {
    const s = store.get(SETTINGS_KEY) || {};
    if (s.color) ui.setColor.value = s.color;
    if (s.distance) ui.setDistance.value = s.distance;
    if (s.sensitivity) ui.setSensitivity.value = s.sensitivity;
    if (s.slowmo) ui.setSlowmo.value = s.slowmo;
    ui.setDebug.checked = !!s.debug;
    ui.setSpeak.checked = !!s.speak;
    if (s.playback) ui.setPlayback.value = s.playback;
    applySettings();
  }

  function saveSettings() {
    store.set(SETTINGS_KEY, {
      color: ui.setColor.value, distance: ui.setDistance.value,
      sensitivity: ui.setSensitivity.value, slowmo: ui.setSlowmo.value, debug: ui.setDebug.checked,
      speak: ui.setSpeak.checked, playback: ui.setPlayback.value, camera: ui.setCamera.value,
    });
  }

  function applySettings() {
    detector.color = ui.setColor.value;
    detector.sensitivity = Number(ui.setSensitivity.value);
    if (state.source === 'file' && ui.setPlayback.value !== 'auto') video.playbackRate = Number(ui.setPlayback.value);
    if (state.calibration && state.source !== 'demo') {
      state.calibration.distanceCm = Number(ui.setDistance.value) || state.calibration.distanceCm;
      saveCalibration();
    }
    updateCalibInfo();
  }

  ['setColor', 'setDistance', 'setSensitivity', 'setSlowmo', 'setPlayback', 'setDebug', 'setSpeak'].forEach(k => {
    ui[k].addEventListener('change', () => { applySettings(); saveSettings(); });
  });

  let toastTimer = 0;
  function toast(msg, ms = 4500) {
    ui.toast.textContent = msg;
    ui.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), ms);
  }

  /* ---------- Bronnen ---------- */

  async function startCamera(deviceIdArg) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Camera niet beschikbaar. Open de app via https, of gebruik Video of Demo.');
      return;
    }
    stopSource();
    try {
      const saved = (store.get(SETTINGS_KEY) || {}).camera;
      const deviceId = deviceIdArg || ui.setCamera.value || saved;
      const base = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: { ideal: 'environment' } },
        });
      } catch (e) {
        if (!deviceId || e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: { ideal: 'environment' } } });
      }
      state.stream = stream;
      state.source = 'camera';
      video.srcObject = stream;
      await video.play();
      const track = stream.getVideoTracks()[0];
      track.addEventListener('ended', () => {
        if (state.stream === stream && document.visibilityState === 'visible') setTimeout(resumeCamera, 500);
      });
      const fps = track.getSettings().frameRate;
      onSourceReady('Camera' + (fps ? ` · ${Math.round(fps)} fps` : ''));
      listCameras(track.getSettings().deviceId);
      if (fps && fps < 50) {
        toast(`Deze camera filmt op ${Math.round(fps)} fps. Snelle ballen worden dan wazig. Voor harde slagen: film in slow-motion en open de video.`, 7000);
      }
    } catch (err) {
      console.error(err);
      const blocked = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      toast(blocked
        ? 'Geen toegang tot de camera. Geef toestemming, of open de app via de GitHub Pages-link. Video en Demo werken wel.'
        : 'Camera starten mislukt: ' + (err.message || err.name));
    }
  }

  async function listCameras(activeId) {
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      ui.setCamera.innerHTML = cams.map((c, i) => {
        const o = document.createElement('option');
        o.value = c.deviceId;
        o.textContent = c.label || `Camera ${i + 1}`;
        o.selected = c.deviceId === activeId;
        return o.outerHTML;
      }).join('');
      ui.setCamera.disabled = cams.length < 2;
    } catch (e) { /* negeren */ }
  }

  function openFile(file) {
    if (!file) return;
    stopSource();
    state.source = 'file';
    video.src = URL.createObjectURL(file);
    video.loop = false;
    video.onloadeddata = () => {
      video.playbackRate = ui.setPlayback.value === 'auto' ? 0.25 : Number(ui.setPlayback.value);
      video.pause();
      onSourceReady('Video · ' + file.name);
    };
    video.onended = () => { if (state.measuring) toggleMeasure(); };
  }

  /* Demo: een getekende tafel met een bal die heen en weer vliegt, als videostroom. */
  const DEMO_CALIB = { p1: { x: 140, y: 470 }, p2: { x: 1140, y: 470 }, distanceCm: 274, videoW: 1280, videoH: 720 };

  function startDemo() {
    stopSource();
    const c = document.createElement('canvas');
    c.width = 1280; c.height = 720;
    if (!c.captureStream) { toast('Je browser ondersteunt de demo niet.'); return; }
    const g = c.getContext('2d');
    const pxPerM = 1000 / 2.74;
    const demo = { canvas: c, running: true, rally: null };
    state.demo = demo;

    const newRally = (fromLeft, t) => {
      const kmh = 22 + Math.random() * 28;               // 22–50 km/u
      const vx = kmh / 3.6 * pxPerM;                       // px/s horizontaal
      const x0 = fromLeft ? 150 : 1130, x1 = fromLeft ? 1130 : 150;
      return { t0: t, x0, x1, dur: Math.abs(x1 - x0) / vx, h: 120 + Math.random() * 90, fromLeft };
    };

    const draw = now => {
      if (!demo.running) return;
      const t = now / 1000;
      if (!demo.rally) demo.rally = newRally(true, t + 0.6);
      let r = demo.rally;
      if (t > r.t0 + r.dur) r = demo.rally = newRally(!r.fromLeft, r.t0 + r.dur + 0.35);

      const sky = g.createLinearGradient(0, 0, 0, 720);
      sky.addColorStop(0, '#1d2230'); sky.addColorStop(1, '#0b0d11');
      g.fillStyle = sky; g.fillRect(0, 0, 1280, 720);
      g.fillStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.ellipse(640, 690, 560, 14, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#2a2f3a'; g.fillRect(170, 488, 16, 200); g.fillRect(1094, 488, 16, 200);
      g.fillStyle = '#2253d6'; g.fillRect(140, 470, 1000, 18);
      g.fillStyle = '#e8ecf5'; g.fillRect(140, 470, 1000, 3); g.fillRect(638, 410, 4, 60);
      g.fillStyle = 'rgba(232,236,245,.5)'; g.fillRect(600, 410, 80, 2);

      const u = (t - r.t0) / r.dur;
      if (u >= 0 && u <= 1) {
        const x = r.x0 + (r.x1 - r.x0) * u;
        // Boog over het net, stuit op ~75%, dan een kleinere boog.
        const y = u < 0.75 ? 461 - r.h * Math.sin(Math.PI * u / 0.75) : 461 - r.h * 0.35 * Math.sin(Math.PI * (u - 0.75) / 0.25);
        g.fillStyle = '#ff6a1f'; g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.fill();
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);

    const stream = c.captureStream(60);
    state.stream = stream;
    state.source = 'demo';
    video.srcObject = stream;
    video.play().then(() => {
      onSourceReady('Demo · gesimuleerde bal');
      state.calibration = { ...DEMO_CALIB };
      updateCalibInfo();
      drawOverlay();
      if (!state.measuring) toggleMeasure();
    });
  }

  function stopSource() {
    if (state.measuring) toggleMeasure();
    if (state.demo) state.demo.running = false;
    state.demo = null;
    if (state.stream) state.stream.getTracks().forEach(t => t.stop());
    state.stream = null;
    if (video.src) URL.revokeObjectURL(video.src);
    video.removeAttribute('src');
    video.srcObject = null;
    state.source = null;
    state.trail = [];
  }

  /*
   * Kalibratie hoort bij één stand van de telefoon: na draaien staat de tafel
   * ergens anders in beeld. We bewaren daarom per beeldformaat én stand een
   * eigen kalibratie, zodat terugdraaien de oude meteen terugzet.
   */
  function orientationName() {
    const o = screen.orientation && screen.orientation.type;
    if (o) return o;                                   // bijv. landscape-primary
    const a = typeof window.orientation === 'number' ? window.orientation : 0; // oud iOS
    return a === 90 ? 'landscape-primary' : a === -90 ? 'landscape-secondary' : a === 180 ? 'portrait-secondary' : 'portrait-primary';
  }

  /*
   * Liggend of staand volgt al uit het beeldformaat (1280×720 vs 720×1280).
   * De schermstand gebruiken we alleen om te zien of de telefoon
   * ondersteboven ligt (180° gedraaid): dan staat de tafel gespiegeld in beeld.
   */
  function calibKey() {
    const dims = `${video.videoWidth}x${video.videoHeight}`;
    if (state.source !== 'camera') return `${dims}|video`;
    return `${dims}|${/secondary/.test(orientationName()) ? 'omgedraaid' : 'normaal'}`;
  }

  function loadCalibrations() {
    const c = store.get(CALIB_KEY);
    if (!c) return {};
    if (c.p1) return { [`${c.videoW}x${c.videoH}|oud`]: c }; // oude opslag (één kalibratie)
    return c;
  }

  function findCalibration() {
    const all = loadCalibrations();
    const c = all[calibKey()] || all[`${video.videoWidth}x${video.videoHeight}|oud`];
    return c && c.videoW === video.videoWidth && c.videoH === video.videoHeight ? c : null;
  }

  function saveCalibration() {
    if (!state.calibration || state.source === 'demo') return;
    const all = loadCalibrations();
    all[calibKey()] = state.calibration;
    store.set(CALIB_KEY, all);
  }

  /* Beeldformaat instellen; opnieuw na draaien van de telefoon. */
  function configureGeometry() {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return false;
    proc.width = PROC_WIDTH;
    proc.height = Math.round(PROC_WIDTH * h / w);
    ui.stage.style.setProperty('--ar', `${w} / ${h}`);
    ui.stage.classList.toggle('tall', h > w);
    state.dims = `${w}x${h}`;
    state.geometry = state.dims + '|' + (state.source === 'camera' ? calibKey() : '');
    return true;
  }

  let geoTimer = 0;
  function onGeometryChange() {
    clearTimeout(geoTimer);
    // Even wachten: tijdens het draaien komen er meerdere events en formaten.
    geoTimer = setTimeout(applyGeometryChange, 350);
  }

  function applyGeometryChange() {
    geoTimer = 0;
    if (!state.source) return;
    if (state.source === 'camera' && video.paused) video.play().catch(() => {});
    const before = state.geometry;
    if (!configureGeometry() || state.geometry === before) { drawOverlay(); return; }

    // Lopende slag afsluiten en alle beeldgeheugen wissen: het oude beeld past niet meer.
    const shot = analyzer.flush();
    if (shot) onShot(shot);
    analyzer.last = null;
    analyzer.velocity = null;
    detector.reset();
    tracker.reset();
    state.trail = [];

    if (state.source === 'demo') {
      state.calibration = { ...DEMO_CALIB };
    } else {
      state.calibration = findCalibration();
      if (state.calibration) {
        toast('Telefoon gedraaid: kalibratie voor deze stand hersteld.', 2500);
      } else {
        toast('Telefoon gedraaid: tik opnieuw op beide tafeluiteinden.', 4000);
        startCalibration();
      }
    }
    updateCalibInfo();
    drawOverlay();
  }

  function onSourceReady(label) {
    ui.placeholder.classList.add('hidden');
    ui.status.textContent = label;
    ui.status.classList.add('live');
    ui.btnCalibrate.disabled = false;
    configureGeometry();
    detector.reset();
    tracker.reset();
    state.clock = null;
    state.lastMedia = null;
    state.minDelta = Infinity;
    state.drops = [];
    state.calibration = findCalibration();
    updateCalibInfo();
    startLoop();
  }

  /* ---------- Kalibratie ---------- */

  function startCalibration() {
    if (state.source === 'demo') { toast('De demo is al gekalibreerd op de tafellengte.'); return; }
    state.calibrating = true;
    state.calibPoints = [];
    ui.calibHint.textContent = 'Tik op het eerste punt, bijv. de linker tafelrand';
    ui.calibHint.classList.remove('hidden');
    ui.btnCalibrate.classList.add('on');
    ui.stage.classList.add('picking');
    if (state.source === 'file') video.pause();
  }

  function onStageTap(ev) {
    if (!state.calibrating) return;
    const p = clientToVideo(ev.clientX, ev.clientY);
    if (!p) return;
    state.calibPoints.push(p);
    if (state.calibPoints.length === 1) {
      ui.calibHint.textContent = 'Nu het tweede punt, bijv. de rechter tafelrand';
    } else {
      const [p1, p2] = state.calibPoints;
      state.calibration = { p1, p2, distanceCm: Number(ui.setDistance.value) || 274, videoW: video.videoWidth, videoH: video.videoHeight };
      saveCalibration();
      state.calibrating = false;
      ui.calibHint.classList.add('hidden');
      ui.btnCalibrate.classList.remove('on');
      ui.stage.classList.remove('picking');
      updateCalibInfo();
      toast(`Gekalibreerd op ${state.calibration.distanceCm} cm. Druk op Meten.`, 2500);
    }
    drawOverlay();
  }

  function metersPerVideoPx() {
    const c = state.calibration;
    if (!c) return null;
    const px = Math.hypot(c.p2.x - c.p1.x, c.p2.y - c.p1.y);
    return px > 0 ? (c.distanceCm / 100) / px : null;
  }

  function updateCalibInfo() {
    const mpp = metersPerVideoPx();
    ui.calibInfo.textContent = mpp ? `Gekalibreerd · ${(mpp * 1000).toFixed(1)} mm/px` : 'Niet gekalibreerd';
    ui.calibInfo.classList.toggle('ok', !!mpp);
    ui.btnMeasure.disabled = !(mpp && state.source);
    if (!state.measuring) {
      ui.hudLabel.textContent = !state.source ? 'Kies een bron om te beginnen'
        : mpp ? 'Klaar om te meten' : 'Kalibreer eerst op de tafel';
    }
  }

  /* ---------- Meten ---------- */

  function toggleMeasure() {
    state.measuring = !state.measuring;
    ui.btnMeasure.classList.toggle('on', state.measuring);
    ui.measureIcon.setAttribute('href', state.measuring ? '#i-pause' : '#i-play');
    ui.measureText.textContent = state.measuring ? 'Stop' : 'Meten';
    if (state.measuring) {
      detector.reset();
      tracker.reset();
      analyzer.last = null;
      analyzer.velocity = null;
      state.lastFrameTime = null;
      state.drops = [];
      keepAwake(true);
      ui.hudLabel.textContent = 'Meten…';
      if (state.source === 'file') video.play();
    } else {
      const shot = analyzer.flush();
      if (shot) onShot(shot);
      ui.hudLabel.textContent = 'Gepauzeerd';
      keepAwake(false);
      if (state.source === 'file') video.pause();
      saveSession();
    }
  }

  /* Scherm aan houden terwijl de telefoon op het statief staat te meten. */
  async function keepAwake(on) {
    try {
      if (on && !state.wakeLock && navigator.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      } else if (!on && state.wakeLock) {
        await state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch (e) { /* niet ondersteund of geweigerd */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (state.measuring) keepAwake(true);
    resumeCamera();
  });

  /* Camera weer op gang brengen als het systeem hem stopte (draaien, app wisselen, scherm uit). */
  function resumeCamera() {
    if (state.source !== 'camera' || !state.stream) return;
    const track = state.stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') {
      const wasMeasuring = state.measuring;
      startCamera(ui.setCamera.value || undefined).then(() => {
        if (wasMeasuring && !state.measuring && metersPerVideoPx()) toggleMeasure();
      });
    } else if (video.paused) {
      video.play().catch(() => {});
    }
  }

  function resetSession() {
    if (state.measuring) toggleMeasure();
    analyzer.reset();
    state.trail = [];
    state.savedCount = 0;
    setGauge(0, 0);
    ui.hudSpeed.textContent = '0';
    renderStats();
    renderShots();
    drawOverlay();
  }

  function startLoop() {
    if (state.loopActive) return;
    state.loopActive = true;
    const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const next = () => hasRVFC ? video.requestVideoFrameCallback(step) : requestAnimationFrame(() => step());
    const step = (now, meta) => {
      if (!state.source) { state.loopActive = false; return; }
      const t = frameTime(now, meta);
      if (t !== null) processFrame(t);
      next();
    };
    next();
  }

  /*
   * Tijdstip van het frame in seconden. Voor video's is dat de tijd in het
   * bestand (exact). Live gebruiken we het opnamemoment als de browser dat
   * geeft, anders de mediatijd als die oploopt, anders de klok. De keuze wordt
   * één keer per bron gemaakt zodat klokken nooit door elkaar lopen.
   */
  function frameTime(now, meta) {
    if (state.source === 'file') {
      const raw = meta ? meta.mediaTime : video.currentTime;
      trackDrops(raw);
      return raw / Math.max(1, Number(ui.setSlowmo.value) || 1);
    }
    const nowS = (typeof now === 'number' ? now : performance.now()) / 1000;
    if (!meta) return nowS;
    if (!state.clock) {
      if (typeof meta.captureTime === 'number' && meta.captureTime > 0) state.clock = 'capture';
      else if (state.lastMedia !== null && meta.mediaTime > state.lastMedia) state.clock = 'media';
      else if (state.lastMedia !== null) state.clock = 'now';
      state.lastMedia = meta.mediaTime;
      if (!state.clock) return nowS;
    }
    if (state.clock === 'capture') return meta.captureTime / 1000;
    if (state.clock === 'media') return meta.mediaTime;
    return nowS;
  }

  /*
   * Video's met hoge framerate (slow-motion) kan de browser op 1× niet frame
   * voor frame tonen. Merken we dat er frames wegvallen, dan halveren we de
   * afspeelsnelheid (bij "Automatisch"), zodat elk frame geanalyseerd wordt.
   */
  function trackDrops(raw) {
    if (!state.measuring || state.lastMedia === null || raw <= state.lastMedia) { state.lastMedia = raw; return; }
    const d = raw - state.lastMedia;
    state.lastMedia = raw;
    if (d < state.minDelta) state.minDelta = d;
    state.drops.push(d > state.minDelta * 1.6 ? 1 : 0);
    if (state.drops.length > 24) state.drops.shift();
    const dropped = state.drops.reduce((a, b) => a + b, 0);
    if (ui.setPlayback.value === 'auto' && state.drops.length >= 12 && dropped >= 4 && video.playbackRate > 0.07) {
      video.playbackRate = Math.max(0.0625, video.playbackRate / 2);
      state.drops = [];
      ui.status.textContent = `Video · ${video.playbackRate}× (elk frame wordt geanalyseerd)`;
    }
  }

  function processFrame(t) {
    if (!video.videoWidth) return;
    // Tijdens het draaien: frames met het nieuwe formaat niet met de oude
    // instellingen analyseren.
    if (state.dims !== `${video.videoWidth}x${video.videoHeight}`) {
      if (!geoTimer) geoTimer = setTimeout(applyGeometryChange, 150);
      return;
    }
    if (state.lastFrameTime !== null && t === state.lastFrameTime) return;
    state.lastFrameTime = t;

    if (state.measuring && metersPerVideoPx() && !state.calibrating) {
      const mpp = metersPerVideoPx();
      const scale = video.videoWidth / proc.width;
      pctx.drawImage(video, 0, 0, proc.width, proc.height);
      const img = pctx.getImageData(0, 0, proc.width, proc.height);

      // 1. Alle blobs die qua kleur, beweging, grootte en vorm een bal kunnen zijn.
      const ballPx = BALL_DIAMETER_M / (mpp * scale);
      detector.detect(img, null, ballPx);
      const k = scale * mpp; // analysepixels → meters
      const cands = detector.lastCandidates.map(c => ({ x: c.x * k, y: c.y * k }));
      // 2. Sporen volgen; alleen een spoor dat als vliegende bal beweegt telt.
      const pts = tracker.step(cands, t);

      if (state.trail.length && state.trail[state.trail.length - 1].t > t) state.trail = [];
      for (const p of pts) {
        state.trail.push({ x: p.x / mpp, y: p.y / mpp, t: p.t });
        // 3. Snelheid en slagen.
        const shot = analyzer.update(p, p.t);
        if (shot) onShot(shot);
      }
      if (!pts.length) {
        const shot = analyzer.update(null, t);
        if (shot) onShot(shot);
      }
      while (state.trail.length && t - state.trail[0].t > 0.6) state.trail.shift();
      const det = pts.length > 0;
      if (det && analyzer.currentSpeed) {
        const v = analyzer.currentSpeed;
        ui.hudSpeed.textContent = Math.round(v);
        setGauge(v, state.sessionPeak);
        state.lastSpeedAt = t;
      } else if (t - state.lastSpeedAt > 1.2) {
        setGauge(0, state.sessionPeak);
      }
    }
    drawOverlay();
  }

  function setGauge(v, peak) {
    const pct = x => Math.max(0, Math.min(100, x / GAUGE_MAX * 100));
    ui.gaugeFill.setAttribute('stroke-dasharray', `${pct(v)} 100`);
    ui.gaugeFill.classList.toggle('off', !(v > 0));
    ui.gaugePeak.classList.toggle('off', !(peak > 0));
    // Piekmarkering: een dun streepje op de ring.
    const p = pct(peak);
    ui.gaugePeak.setAttribute('stroke-dasharray', peak ? `0 ${Math.max(0, p - 0.8)} 1.6 100` : '0 100');
  }

  function speak(kmh) {
    if (!ui.setSpeak.checked || !window.speechSynthesis) return;
    const now = performance.now();
    if (now - state.lastSpoken < 1200) return; // niet door elkaar praten in een rally
    state.lastSpoken = now;
    try {
      const u = new SpeechSynthesisUtterance(String(Math.round(kmh)));
      u.lang = 'nl-NL';
      u.rate = 1.2;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch (e) { /* negeren */ }
  }

  function onShot(shot) {
    speak(shot.peak);
    state.sessionPeak = Math.max(state.sessionPeak, shot.peak);
    ui.hudSpeed.textContent = Math.round(shot.peak);
    setGauge(shot.peak, state.sessionPeak);
    ui.hudLabel.textContent = `Slag ${analyzer.shots.length} · piek ${Math.round(shot.peak)} km/u`;
    renderStats();
    renderShots();
  }

  /* ---------- Weergave ---------- */

  function renderStats() {
    const s = analyzer.stats();
    if (!s.count) state.sessionPeak = 0;
    ui.statShots.textContent = s.count;
    ui.statMax.textContent = s.count ? Math.round(s.max) : '–';
    ui.statAvg.textContent = s.count ? Math.round(s.avg) : '–';
  }

  const barRow = (n, value, max, sub, best) => `
    <li class="${best ? 'best' : ''}">
      <span class="n">${n}</span>
      <span class="track"><i style="width:${Math.max(3, value / max * 100).toFixed(1)}%"></i></span>
      <span class="v">${Math.round(value)}<small>km/u</small></span>
      <span class="sub">${sub}</span>
    </li>`;

  function renderShots() {
    const all = analyzer.shots;
    if (!all.length) {
      ui.shotList.innerHTML = '<li class="empty">Nog geen slagen. Probeer de Demo om te zien hoe het werkt.</li>';
      return;
    }
    const max = analyzer.stats().max;
    ui.shotList.innerHTML = all.slice(-30).map((s, i, arr) => {
      const n = all.length - arr.length + i + 1;
      return barRow('#' + n, s.peak, max, `gem. ${Math.round(s.avg)} km/u · naar ${s.direction}`, s.peak === max);
    }).reverse().join('');
  }

  function loadSessions() { return store.get(SESSIONS_KEY) || []; }

  function saveSession() {
    const s = analyzer.stats();
    if (!s.count || s.count === state.savedCount || state.source === 'demo') return;
    const sessions = loadSessions();
    if (state.savedCount && sessions.length) sessions.pop();
    sessions.push({ date: Date.now(), count: s.count, max: s.max, avg: s.avg });
    store.set(SESSIONS_KEY, sessions.slice(-50));
    state.savedCount = s.count;
    renderSessions();
  }

  function renderSessions() {
    const sessions = loadSessions();
    if (!sessions.length) {
      ui.sessionList.innerHTML = '<li class="empty">Nog geen opgeslagen sessies. Ze verschijnen hier na het stoppen van een meting.</li>';
      return;
    }
    const max = Math.max(...sessions.map(s => s.max));
    ui.sessionList.innerHTML = sessions.slice().reverse().map(s => {
      const d = new Date(s.date);
      const when = d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
      const time = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
      return barRow(when, s.max, max, `${time} · ${s.count} slagen · gem. ${Math.round(s.avg)} km/u`, s.max === max);
    }).join('');
  }

  /* ---------- Overlay ---------- */

  function fitRect(w, h) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const s = Math.min(w / vw, h / vh);
    return { s, ox: (w - vw * s) / 2, oy: (h - vh * s) / 2 };
  }

  function clientToVideo(cx, cy) {
    const r = overlay.getBoundingClientRect();
    const f = fitRect(r.width, r.height);
    if (!f) return null;
    const x = (cx - r.left - f.ox) / f.s, y = (cy - r.top - f.oy) / f.s;
    if (x < 0 || y < 0 || x > video.videoWidth || y > video.videoHeight) return null;
    return { x, y };
  }

  function drawOverlay() {
    const dpr = window.devicePixelRatio || 1;
    const w = overlay.clientWidth, h = overlay.clientHeight;
    if (overlay.width !== Math.round(w * dpr) || overlay.height !== Math.round(h * dpr)) {
      overlay.width = Math.round(w * dpr);
      overlay.height = Math.round(h * dpr);
    }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, w, h);
    const f = fitRect(w, h);
    if (!f || !state.source) return;
    const S = p => [f.ox + p.x * f.s, f.oy + p.y * f.s];

    // Kalibratie: maatlijn met eindpunten en afstand
    const pts = state.calibrating ? state.calibPoints
      : state.calibration ? [state.calibration.p1, state.calibration.p2] : [];
    octx.strokeStyle = octx.fillStyle = 'rgba(255,255,255,.9)';
    octx.lineWidth = 1.5;
    pts.forEach(p => { const [x, y] = S(p); octx.beginPath(); octx.arc(x, y, 5, 0, Math.PI * 2); octx.fill(); });
    if (pts.length === 2) {
      const [a, b] = pts.map(S);
      octx.setLineDash([5, 5]);
      octx.beginPath(); octx.moveTo(...a); octx.lineTo(...b); octx.stroke();
      octx.setLineDash([]);
      if (!state.calibrating && state.calibration) {
        const label = `${state.calibration.distanceCm} cm`;
        octx.font = '600 13px Inter, system-ui, sans-serif';
        const tw = octx.measureText(label).width;
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2 + 22;
        octx.fillStyle = 'rgba(16,18,22,.75)';
        octx.beginPath();
        if (octx.roundRect) octx.roundRect(mx - tw / 2 - 8, my - 11, tw + 16, 22, 11);
        else octx.rect(mx - tw / 2 - 8, my - 11, tw + 16, 22);
        octx.fill();
        octx.fillStyle = '#fff'; octx.textAlign = 'center'; octx.textBaseline = 'middle';
        octx.fillText(label, mx, my);
      }
    }

    if (ui.setDebug.checked && state.measuring) {
      const scale = video.videoWidth / proc.width;
      // Grijs = afgekeurd (verkeerde grootte/vorm), groen = mogelijke bal.
      octx.fillStyle = 'rgba(141,150,168,.7)';
      for (const bl of detector.lastBlobs.slice(0, 300)) {
        const [x, y] = S({ x: bl.x * scale, y: bl.y * scale });
        octx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
      octx.strokeStyle = 'rgba(61,220,151,.95)';
      octx.lineWidth = 1.5;
      for (const bl of detector.lastCandidates) {
        const [x, y] = S({ x: bl.x * scale, y: bl.y * scale });
        octx.strokeRect(x - 6, y - 6, 12, 12);
      }
    }

    // Spoor van de bal: vervagende oranje staart
    const tr = state.trail;
    if (tr.length) {
      octx.lineCap = 'round';
      for (let i = 1; i < tr.length; i++) {
        const k = i / tr.length;
        octx.strokeStyle = `rgba(255,106,31,${k * 0.9})`;
        octx.lineWidth = 2 + k * 5;
        octx.beginPath(); octx.moveTo(...S(tr[i - 1])); octx.lineTo(...S(tr[i])); octx.stroke();
      }
      const [x, y] = S(tr[tr.length - 1]);
      octx.strokeStyle = '#fff'; octx.lineWidth = 2;
      octx.beginPath(); octx.arc(x, y, 13, 0, Math.PI * 2); octx.stroke();
    }
  }

  /* ---------- Events ---------- */

  ui.btnCamera.addEventListener('click', () => startCamera());
  ui.setCamera.addEventListener('change', () => { saveSettings(); if (state.source === 'camera') startCamera(ui.setCamera.value); });
  ui.fileInput.addEventListener('change', e => { openFile(e.target.files[0]); e.target.value = ''; });
  $('btnFile').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ui.fileInput.click(); } });
  ui.btnDemo.addEventListener('click', startDemo);
  ui.btnCalibrate.addEventListener('click', startCalibration);
  ui.btnMeasure.addEventListener('click', toggleMeasure);
  ui.btnReset.addEventListener('click', resetSession);
  overlay.addEventListener('pointerdown', onStageTap);
  // Draaien van de telefoon: het videoformaat en/of de schermstand verandert.
  video.addEventListener('resize', onGeometryChange);
  if (screen.orientation) screen.orientation.addEventListener('change', onGeometryChange);
  window.addEventListener('orientationchange', onGeometryChange);
  const resizeObs = new ResizeObserver(drawOverlay);
  resizeObs.observe(overlay);

  loadSettings();
  setGauge(0, 0);
  renderShots();
  renderSessions();

  if ('serviceWorker' in navigator && location.protocol === 'https:' && !location.hostname.endsWith('claude.ai')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  window.ttspeed = { state, detector, tracker, analyzer, proc };
}
