/* TT Speed – app-logica: camera, kalibratie, meetlus en weergave. */
(function () {
  'use strict';

  const PROC_WIDTH = 320; // breedte van het verkleinde analysebeeld

  const $ = id => document.getElementById(id);
  const video = $('video');
  const overlay = $('overlay');
  const octx = overlay.getContext('2d');
  const proc = document.createElement('canvas');
  const pctx = proc.getContext('2d', { willReadFrequently: true });

  const ui = {
    status: $('status'), placeholder: $('placeholder'),
    hudSpeed: $('hudSpeed'), hudLabel: $('hudLabel'), calibHint: $('calibHint'),
    btnCamera: $('btnCamera'), fileInput: $('fileInput'),
    btnCalibrate: $('btnCalibrate'), btnMeasure: $('btnMeasure'), btnReset: $('btnReset'),
    statCurrent: $('statCurrent'), statMax: $('statMax'), statAvg: $('statAvg'), statShots: $('statShots'),
    shotList: $('shotList'), sessionList: $('sessionList'), calibInfo: $('calibInfo'),
    setColor: $('setColor'), setDistance: $('setDistance'), setSensitivity: $('setSensitivity'),
    setSlowmo: $('setSlowmo'), setPlayback: $('setPlayback'), setDebug: $('setDebug'),
  };

  const detector = new BallDetector();
  const analyzer = new SpeedAnalyzer();

  const state = {
    source: null,        // 'camera' | 'file'
    stream: null,
    measuring: false,
    calibrating: false,
    calibPoints: [],     // tijdens kalibreren, in videopixels
    calibration: null,   // { p1, p2, distanceCm, videoW, videoH }
    trail: [],           // recente balposities in videopixels
    lastDetection: null,
    lastFrameTime: null,
    loopActive: false,
    lastSpeedAt: 0,
  };

  /* ---------- Instellingen ---------- */

  const SETTINGS_KEY = 'ttspeed.settings';
  const CALIB_KEY = 'ttspeed.calibration';
  const SESSIONS_KEY = 'ttspeed.sessions';

  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
      if (s.color) ui.setColor.value = s.color;
      if (s.distance) ui.setDistance.value = s.distance;
      if (s.sensitivity) ui.setSensitivity.value = s.sensitivity;
      if (s.slowmo) ui.setSlowmo.value = s.slowmo;
      ui.setDebug.checked = !!s.debug;
      state.calibration = JSON.parse(localStorage.getItem(CALIB_KEY));
    } catch (e) { /* negeren */ }
    applySettings();
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      color: ui.setColor.value,
      distance: ui.setDistance.value,
      sensitivity: ui.setSensitivity.value,
      slowmo: ui.setSlowmo.value,
      debug: ui.setDebug.checked,
    }));
  }

  function applySettings() {
    detector.color = ui.setColor.value;
    detector.sensitivity = Number(ui.setSensitivity.value);
    video.playbackRate = Number(ui.setPlayback.value);
    if (state.calibration) {
      state.calibration.distanceCm = Number(ui.setDistance.value) || state.calibration.distanceCm;
      localStorage.setItem(CALIB_KEY, JSON.stringify(state.calibration));
    }
    updateCalibInfo();
  }

  ['setColor', 'setDistance', 'setSensitivity', 'setSlowmo', 'setPlayback', 'setDebug'].forEach(k => {
    ui[k].addEventListener('change', () => { applySettings(); saveSettings(); });
  });

  /* ---------- Bron: camera of video ---------- */

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Je browser geeft geen toegang tot de camera. Open de app via https (of localhost).');
      return;
    }
    stopSource();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 120 },
        },
      });
      state.stream = stream;
      state.source = 'camera';
      video.srcObject = stream;
      await video.play();
      const fps = stream.getVideoTracks()[0].getSettings().frameRate;
      onSourceReady(`Camera ${video.videoWidth}×${video.videoHeight}` + (fps ? ` @ ${Math.round(fps)} fps` : ''));
    } catch (err) {
      console.error(err);
      alert('Camera starten mislukt: ' + (err.message || err.name));
    }
  }

  function openFile(file) {
    if (!file) return;
    stopSource();
    state.source = 'file';
    video.src = URL.createObjectURL(file);
    video.loop = false;
    video.playbackRate = Number(ui.setPlayback.value);
    video.onloadeddata = () => {
      onSourceReady(`Video ${video.videoWidth}×${video.videoHeight}`);
      video.pause();
    };
    video.onended = () => { if (state.measuring) toggleMeasure(); };
  }

  function stopSource() {
    if (state.measuring) toggleMeasure();
    if (state.stream) state.stream.getTracks().forEach(t => t.stop());
    state.stream = null;
    if (video.src) URL.revokeObjectURL(video.src);
    video.removeAttribute('src');
    video.srcObject = null;
    state.source = null;
  }

  function onSourceReady(label) {
    ui.placeholder.classList.add('hidden');
    ui.status.textContent = label;
    ui.status.classList.add('live');
    ui.btnCalibrate.disabled = false;
    const h = Math.round(PROC_WIDTH * video.videoHeight / video.videoWidth);
    proc.width = PROC_WIDTH;
    proc.height = h;
    detector.reset();
    // Kalibratie van een andere resolutie is niet bruikbaar.
    const c = state.calibration;
    if (c && (c.videoW !== video.videoWidth || c.videoH !== video.videoHeight)) {
      state.calibration = null;
    }
    updateCalibInfo();
    startLoop();
  }

  /* ---------- Kalibratie ---------- */

  function startCalibration() {
    state.calibrating = true;
    state.calibPoints = [];
    ui.calibHint.innerHTML = 'Tik op <b>punt 1</b> van je referentie (bijv. linker tafelrand)';
    ui.calibHint.classList.remove('hidden');
    ui.btnCalibrate.classList.add('active');
    if (state.source === 'file') video.pause();
  }

  function onStageTap(ev) {
    if (!state.calibrating) return;
    const p = clientToVideo(ev.clientX, ev.clientY);
    if (!p) return;
    state.calibPoints.push(p);
    if (state.calibPoints.length === 1) {
      ui.calibHint.innerHTML = 'Tik op <b>punt 2</b> (bijv. rechter tafelrand)';
    } else {
      const [p1, p2] = state.calibPoints;
      state.calibration = {
        p1, p2,
        distanceCm: Number(ui.setDistance.value) || 274,
        videoW: video.videoWidth, videoH: video.videoHeight,
      };
      localStorage.setItem(CALIB_KEY, JSON.stringify(state.calibration));
      state.calibrating = false;
      ui.calibHint.classList.add('hidden');
      ui.btnCalibrate.classList.remove('active');
      updateCalibInfo();
    }
    drawOverlay();
  }

  /** Meter per videopixel volgens de kalibratie. */
  function metersPerVideoPx() {
    const c = state.calibration;
    if (!c) return null;
    const px = Math.hypot(c.p2.x - c.p1.x, c.p2.y - c.p1.y);
    return px > 0 ? (c.distanceCm / 100) / px : null;
  }

  function updateCalibInfo() {
    const mpp = metersPerVideoPx();
    if (mpp) {
      ui.calibInfo.textContent = `Gekalibreerd: ${state.calibration.distanceCm} cm = ` +
        `${Math.round((state.calibration.distanceCm / 100) / mpp)} px (${(mpp * 1000).toFixed(2)} mm/px)`;
      ui.calibInfo.classList.add('ok');
    } else {
      ui.calibInfo.textContent = 'Niet gekalibreerd – tik op "Kalibreren" en markeer twee punten met een bekende afstand.';
      ui.calibInfo.classList.remove('ok');
    }
    ui.btnMeasure.disabled = !(mpp && state.source);
    if (!state.measuring) {
      ui.hudLabel.textContent = !state.source ? 'Start de camera'
        : mpp ? 'Klaar om te meten' : 'Kalibreer eerst';
    }
  }

  /* ---------- Meten ---------- */

  function toggleMeasure() {
    state.measuring = !state.measuring;
    if (state.measuring) {
      detector.reset();
      analyzer.last = null;
      analyzer.velocity = null;
      state.lastFrameTime = null;
      ui.btnMeasure.textContent = '⏸️ Stop';
      ui.hudLabel.textContent = 'Meten…';
      if (state.source === 'file') video.play();
    } else {
      const shot = analyzer.flush();
      if (shot) onShot(shot);
      ui.btnMeasure.textContent = '▶️ Meten';
      ui.hudLabel.textContent = 'Gepauzeerd';
      if (state.source === 'file') video.pause();
      saveSession();
    }
  }

  function resetSession() {
    if (state.measuring) toggleMeasure();
    analyzer.reset();
    state.trail = [];
    state.savedCount = 0;
    renderStats();
    renderShots();
    ui.hudSpeed.textContent = '–';
  }

  function startLoop() {
    if (state.loopActive) return;
    state.loopActive = true;
    const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const step = (now, meta) => {
      if (!state.source) { state.loopActive = false; return; }
      // Tijd van het frame zelf gebruiken (nauwkeuriger dan de klok).
      let t = meta && typeof meta.mediaTime === 'number' ? meta.mediaTime
        : state.source === 'file' ? video.currentTime : performance.now() / 1000;
      if (state.source === 'file') t /= Math.max(1, Number(ui.setSlowmo.value) || 1);
      processFrame(t);
      if (hasRVFC) video.requestVideoFrameCallback(step);
      else requestAnimationFrame(n => step(n));
    };
    if (hasRVFC) video.requestVideoFrameCallback(step);
    else requestAnimationFrame(n => step(n));
  }

  function processFrame(t) {
    if (!video.videoWidth) return;
    if (state.lastFrameTime !== null && t === state.lastFrameTime) return; // hetzelfde frame
    state.lastFrameTime = t;

    if (state.measuring) {
      const mpp = metersPerVideoPx();
      const scale = video.videoWidth / proc.width; // videopixels per analysepixel
      pctx.drawImage(video, 0, 0, proc.width, proc.height);
      const img = pctx.getImageData(0, 0, proc.width, proc.height);

      const predM = analyzer.predict(t);
      const predicted = predM ? { x: predM.x / mpp / scale, y: predM.y / mpp / scale } : null;
      const det = detector.detect(img, predicted);

      let pos = null;
      if (det) {
        const vx = det.x * scale, vy = det.y * scale;
        pos = { x: vx * mpp, y: vy * mpp };
        state.lastDetection = { x: vx, y: vy, t };
        state.trail.push({ x: vx, y: vy, t });
      }
      while (state.trail.length && t - state.trail[0].t > 0.6) state.trail.shift();
      if (state.trail.length && state.trail[state.trail.length - 1].t > t) state.trail = []; // terugspoelen

      const shot = analyzer.update(pos, t);
      if (shot) onShot(shot);
      if (det && analyzer.currentSpeed) {
        ui.hudSpeed.textContent = Math.round(analyzer.currentSpeed);
        ui.statCurrent.textContent = Math.round(analyzer.currentSpeed);
        state.lastSpeedAt = t;
      } else if (t - state.lastSpeedAt > 1.5) {
        ui.statCurrent.textContent = '–';
      }
    }
    drawOverlay();
  }

  function onShot(shot) {
    ui.hudSpeed.textContent = Math.round(shot.peak);
    ui.hudLabel.textContent = `Slag ${analyzer.shots.length}: piek ${Math.round(shot.peak)} km/u`;
    renderStats();
    renderShots();
  }

  /* ---------- Weergave ---------- */

  function renderStats() {
    const s = analyzer.stats();
    ui.statShots.textContent = s.count;
    ui.statMax.textContent = s.count ? Math.round(s.max) : '–';
    ui.statAvg.textContent = s.count ? Math.round(s.avg) : '–';
  }

  function renderShots() {
    const shots = analyzer.shots.slice(-30).reverse();
    if (!shots.length) {
      ui.shotList.innerHTML = '<li class="empty">Nog geen slagen gemeten</li>';
      return;
    }
    const max = analyzer.stats().max;
    const total = analyzer.shots.length;
    ui.shotList.innerHTML = shots.map((s, i) => `
      <li>
        <span>#${total - i} ${s.peak === max ? '🏆' : ''}</span>
        <span class="meta">gem. ${Math.round(s.avg)} · naar ${s.direction}</span>
        <span class="speed">${Math.round(s.peak)} km/u</span>
      </li>`).join('');
  }

  /** Zet schermcoördinaten om naar videopixels (rekening houdend met object-fit: contain). */
  function clientToVideo(cx, cy) {
    const r = overlay.getBoundingClientRect();
    const f = fitRect(r.width, r.height);
    if (!f) return null;
    const x = (cx - r.left - f.ox) / f.s;
    const y = (cy - r.top - f.oy) / f.s;
    if (x < 0 || y < 0 || x > video.videoWidth || y > video.videoHeight) return null;
    return { x, y };
  }

  function fitRect(w, h) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const s = Math.min(w / vw, h / vh);
    return { s, ox: (w - vw * s) / 2, oy: (h - vh * s) / 2 };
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
    if (!f) return;
    const toScreen = p => [f.ox + p.x * f.s, f.oy + p.y * f.s];

    // Kalibratielijn
    const pts = state.calibrating ? state.calibPoints
      : state.calibration ? [state.calibration.p1, state.calibration.p2] : [];
    octx.strokeStyle = '#f97316';
    octx.fillStyle = '#f97316';
    octx.lineWidth = 2;
    if (pts.length === 2) {
      octx.setLineDash([6, 4]);
      octx.beginPath();
      octx.moveTo(...toScreen(pts[0]));
      octx.lineTo(...toScreen(pts[1]));
      octx.stroke();
      octx.setLineDash([]);
    }
    pts.forEach(p => {
      const [x, y] = toScreen(p);
      octx.beginPath();
      octx.arc(x, y, 6, 0, Math.PI * 2);
      octx.fill();
    });

    // Debug: alle kandidaat-blobs
    if (ui.setDebug.checked && state.measuring) {
      const scale = video.videoWidth / proc.width;
      octx.fillStyle = 'rgba(56,189,248,.8)';
      for (const b of detector.lastBlobs.slice(0, 200)) {
        const [x, y] = toScreen({ x: b.x * scale, y: b.y * scale });
        octx.fillRect(x - 2, y - 2, 4, 4);
      }
    }

    // Spoor van de bal
    const trail = state.trail;
    if (trail.length) {
      for (let i = 1; i < trail.length; i++) {
        const a = toScreen(trail[i - 1]), b = toScreen(trail[i]);
        octx.strokeStyle = `rgba(250,204,21,${i / trail.length})`;
        octx.lineWidth = 3;
        octx.beginPath();
        octx.moveTo(...a);
        octx.lineTo(...b);
        octx.stroke();
      }
      const last = trail[trail.length - 1];
      const [x, y] = toScreen(last);
      octx.strokeStyle = '#facc15';
      octx.lineWidth = 2;
      octx.beginPath();
      octx.arc(x, y, 12, 0, Math.PI * 2);
      octx.stroke();
    }
  }

  /* ---------- Sessies ---------- */

  function loadSessions() {
    try { return JSON.parse(localStorage.getItem(SESSIONS_KEY)) || []; } catch (e) { return []; }
  }

  function saveSession() {
    const s = analyzer.stats();
    if (!s.count || s.count === state.savedCount) return;
    const sessions = loadSessions();
    // Dezelfde sessie bijwerken als we na pauze verder meten.
    if (state.savedCount && sessions.length) sessions.pop();
    sessions.push({ date: Date.now(), count: s.count, max: s.max, avg: s.avg });
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions.slice(-50)));
    state.savedCount = s.count;
    renderSessions();
  }

  function renderSessions() {
    const sessions = loadSessions().slice().reverse();
    if (!sessions.length) {
      ui.sessionList.innerHTML = '<li class="empty">Nog geen sessies opgeslagen</li>';
      return;
    }
    ui.sessionList.innerHTML = sessions.map(s => {
      const d = new Date(s.date);
      return `<li>
        <span>${d.toLocaleDateString('nl-NL')} ${d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}</span>
        <span class="meta">${s.count} slagen · gem. ${Math.round(s.avg)}</span>
        <span class="speed">${Math.round(s.max)} km/u</span>
      </li>`;
    }).join('');
  }

  /* ---------- Events ---------- */

  ui.btnCamera.addEventListener('click', startCamera);
  ui.fileInput.addEventListener('change', e => openFile(e.target.files[0]));
  ui.btnCalibrate.addEventListener('click', startCalibration);
  ui.btnMeasure.addEventListener('click', toggleMeasure);
  ui.btnReset.addEventListener('click', resetSession);
  overlay.addEventListener('pointerdown', onStageTap);
  window.addEventListener('resize', drawOverlay);

  loadSettings();
  renderSessions();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // Voor tests / debugging in de console.
  window.ttspeed = { state, detector, analyzer };
})();
