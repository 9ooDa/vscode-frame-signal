// Player UI: transport, timeline (waveform / mel spectrogram / loudness lanes, overview strip),
// side panel (level meters + correlation, live spectrum + phase scope, media info, channel mixer),
// keyboard shortcuts and selection export. Playback sync lives in player.js; audio routing in
// audioGraph.js; the analysis data comes from the extension (ffmpeg).
(function () {
  const core = window.VideoPlayerCore;
  const { vscode, video } = core;
  const AN = window.VideoPlayerAnalysis;
  const graph = new window.VideoPlayerAudioGraph([video, core.audio]);
  window.__videoPlayerGraph = graph;

  // ------------------------------------------------------------------ persisted UI state
  const DEFAULTS = {
    panelPx: 0, panelOpen: true, lanes: { wave: true, spec: true, loud: true }, waveScale: 'lin',
    colormap: 'palette', palette: 'tide', specMode: 'mel', paletteV: 3, sideOpen: true, dbFloor: -100, dbCeil: -10, tab: 'levels', volumeDb: 0, muted: false, follow: true,
    pitch: true, fft: 8192, loop: false, hold: true, theme: 'auto', ampZoom: 1, specLo: 0, specHi: 1,
  };
  // Look and layout settings shared by every player (kept by the extension in globalState): the last
  // values set in any player win when a file opens. View state (zoom, volume, loop) stays per editor.
  const SHARED = ['theme', 'palette', 'paletteV', 'colormap', 'specMode', 'waveScale', 'dbFloor', 'dbCeil', 'fft',
    'lanes', 'panelPx', 'panelOpen', 'sideOpen', 'tab', 'follow', 'pitch', 'hold'];
  const LIVE = ['theme', 'palette']; // applied right away in the other open players too
  let shared = {};
  try { shared = JSON.parse(document.body.dataset.prefs || '{}') || {}; } catch { /* none yet */ }
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
  const ui = Object.assign({}, DEFAULTS, (vscode.getState() || {}).ui || {}, pick(shared, SHARED));
  ui.lanes = Object.assign({}, DEFAULTS.lanes, ui.lanes);
  if (ui.paletteV !== 3) { if (ui.colormap === 'tide' || ui.paletteV !== 2) { ui.colormap = 'palette'; } ui.paletteV = 3; } // 0.3.3: palettes
  // Only the keys changed here are sent, so an older player never overwrites newer choices made elsewhere.
  const sent = {}, changed = {};
  for (const k of SHARED) { sent[k] = JSON.stringify(ui[k]); }
  let prefsTimer = 0;
  const save = () => {
    vscode.setState(Object.assign({}, vscode.getState() || {}, { ui }));
    for (const k of SHARED) {
      const j = JSON.stringify(ui[k]);
      if (j !== sent[k]) { sent[k] = j; changed[k] = ui[k]; }
    }
    if (!Object.keys(changed).length) { return; }
    clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => {
      vscode.postMessage({ type: 'prefs', prefs: Object.assign({}, changed) });
      for (const k of Object.keys(changed)) { delete changed[k]; }
    }, 300);
  };

  // ------------------------------------------------------------------ helpers
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dbOf = (a) => (a > 1e-9 ? 20 * Math.log10(a) : -Infinity);
  const fmtDb = (d, digits = 1) => (Number.isFinite(d) && d > -199 ? d.toFixed(digits) : '−∞').replace('-', '−');

  function fmtTime(t, decimals = 3, withHours) {
    if (!Number.isFinite(t) || t < 0) { t = 0; }
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const ss = decimals > 0 ? s.toFixed(decimals).padStart(decimals + 3, '0') : String(Math.floor(s)).padStart(2, '0');
    const hours = withHours ?? h > 0;
    return hours ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
  }
  const fmtHz = (f) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${Math.round(f)} Hz`);
  const fmtBytes = (n) => (n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(2)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
  const fmtRate = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(2)} Mb/s` : b > 0 ? `${Math.round(b / 1000)} kb/s` : '—');
  const layoutName = (n) => ({ 1: 'Mono', 2: 'Stereo', 3: '3.0', 4: 'Quad', 5: '5.0', 6: '5.1', 7: '6.1', 8: '7.1' }[n] || `${n} ch`);
  function toTyped(x, Ctor) {
    if (!x) { return new Ctor(0); }
    if (x instanceof Ctor) { return x; }
    if (x instanceof ArrayBuffer) { return new Ctor(x); }
    if (ArrayBuffer.isView(x)) { return new Ctor(x.buffer, x.byteOffset, x.byteLength / Ctor.BYTES_PER_ELEMENT); }
    return Ctor.from(Array.isArray(x) ? x : Object.values(x));
  }

  const P = {
    play: '<path d="M4.5 2.8v10.4L13 8z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M4 2.5h2.8v11H4zM9.2 2.5H12v11H9.2z" fill="currentColor" stroke="none"/>',
    start: '<path d="M3.5 3v10"/><path d="M12.5 3v10L6 8z" fill="currentColor" stroke="none"/>',
    end: '<path d="M12.5 3v10"/><path d="M3.5 3v10L10 8z" fill="currentColor" stroke="none"/>',
    fprev: '<path d="M10 3.5 5.5 8l4.5 4.5"/>',
    fnext: '<path d="M6 3.5 10.5 8 6 12.5"/>',
    back: '<path d="M8 3.5 3.5 8 8 12.5M13 3.5 8.5 8l4.5 4.5"/>',
    fwd: '<path d="M3 3.5 7.5 8 3 12.5M8 3.5 12.5 8 8 12.5"/>',
    loop: '<path d="M2.5 8V6.5A2.5 2.5 0 0 1 5 4h8l-2-2M13.5 8v1.5A2.5 2.5 0 0 1 11 12H3l2 2"/>',
    vol: '<path d="M2.5 6h2.3L8.3 3v10L4.8 10H2.5z" fill="currentColor" stroke="none"/><path d="M10.5 5.6a3.4 3.4 0 0 1 0 4.8M12.2 3.9a5.8 5.8 0 0 1 0 8.2"/>',
    mute: '<path d="M2.5 6h2.3L8.3 3v10L4.8 10H2.5z" fill="currentColor" stroke="none"/><path d="m10.5 6 4 4m0-4-4 4"/>',
    panel: '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M2 9.5h12M5 11.5h1.5M8 11.5h3"/>',
    full: '<path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10"/>',
    snap: '<rect x="2" y="4.5" width="12" height="8.5" rx="2"/><circle cx="8" cy="8.75" r="2.2"/><path d="M5.6 4.5 6.6 3h2.8l1 1.5"/>',
    help: '<circle cx="8" cy="8" r="6"/><path d="M6.4 6.3a1.7 1.7 0 1 1 2.3 1.6c-.5.2-.7.6-.7 1.1v.3"/><circle cx="8" cy="11.3" r=".7" fill="currentColor" stroke="none"/>',
    zin: '<circle cx="7" cy="7" r="4.5"/><path d="M10.4 10.4 14 14M5 7h4M7 5v4"/>',
    zout: '<circle cx="7" cy="7" r="4.5"/><path d="M10.4 10.4 14 14M5 7h4"/>',
    fit: '<path d="M2.5 3v10M13.5 3v10M5 8h6M6.8 6.2 5 8l1.8 1.8M9.2 6.2 11 8l-1.8 1.8"/>',
    follow: '<path d="M6 2.5v11"/><path d="M8.5 5.5 11 8l-2.5 2.5M11 8H6"/>',
    sel: '<path d="M3 4.5h10M3 11.5h10M4.5 3v10M11.5 3v10" opacity=".9"/>',
    moon: '<path d="M13.2 9.6A5.5 5.5 0 0 1 6.4 2.8a5.5 5.5 0 1 0 6.8 6.8z"/>',
    sun: '<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>',
    auto: '<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" stroke="none"/>',
    vin: '<path d="M8 2v12M5 5l3-3 3 3M5 11l3 3 3-3"/><path d="M2.5 8h2M11.5 8h2"/>',
    vout: '<path d="M8 2v4M8 10v4M5 3.5 8 6.5l3-3M5 12.5l3-3 3 3"/><path d="M2.5 8h11"/>',
    play2: '<path d="M4.5 3v10L12.5 8z" fill="currentColor" stroke="none"/>',
    chevR: '<path d="M6 3.5 10.5 8 6 12.5"/>',
    chevL: '<path d="M10 3.5 5.5 8l4.5 4.5"/>',
    save: '<path d="M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 12.5h10"/>',
    x: '<path d="m4 4 8 8M12 4l-8 8"/>',
    pin: '<path d="M8 2.5v11M3.5 2.5h9"/>',
  };
  const icon = (n) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${P[n]}</svg>`;

  // ------------------------------------------------------------------ DOM
  const stage = $('stage');
  stage.insertAdjacentHTML('beforeend', `
    <div id="topbar"><span id="title"></span><span id="badges"></span></div>
    <div id="bigplay">${icon('play')}</div>`);
  const app = $('app');
  app.insertAdjacentHTML('beforeend', `
  <div id="splitter" title="Drag to resize"></div>
  <div id="transport">
    <div class="group">
      <button class="icon" id="b-start" title="Go to start (Home)">${icon('start')}</button>
      <button class="icon" id="b-back" title="Back 5 s (J)">${icon('back')}</button>
      <button class="icon" id="b-fprev" title="Previous frame (,)">${icon('fprev')}</button>
      <button class="icon play" id="b-play" title="Play / pause (Space, K)">${icon('play')}</button>
      <button class="icon" id="b-fnext" title="Next frame (.)">${icon('fnext')}</button>
      <button class="icon" id="b-fwd" title="Forward 5 s (L)">${icon('fwd')}</button>
      <button class="icon" id="b-end" title="Go to end (End)">${icon('end')}</button>
    </div>
    <div id="time" title="Click to jump to a time — seconds (83.5) or 1:23.5 / 00:01:23.500"><span id="t-cur">00:00.000</span><input class="tin big" id="t-go" spellcheck="false" placeholder="1:02.5" aria-label="Go to time"><span class="tin-hint"><b>Go to a time, then Enter</b><br>seconds <code>12.5</code> <code>12.5s</code> · minutes <code>1:02.5</code> · hours <code>00:01:02.500</code></span> <span class="dur">/ <span id="t-dur">00:00.000</span></span></div>
    <div class="sep"></div>
    <button class="icon" id="b-loop" title="Loop the selection, or the whole file (R)">${icon('loop')}</button>
    <select class="select" id="rate" title="Playback speed">
      ${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((r) => `<option value="${r}">${r}×</option>`).join('')}
    </select>
    <button class="btn" id="b-pitch"></button>
    <div class="spacer"></div>
    <button class="icon" id="b-mute" title="Mute (M)">${icon('vol')}</button>
    <input type="range" id="volume" min="-60" max="12" step="0.5" title="Volume, up to +12 dB (↑ / ↓). Double-click: 0 dB">
    <span class="readout" id="vol-readout"></span>
    <div class="sep"></div>
    <button class="icon" id="b-snap" title="Copy the current frame as an image">${icon('snap')}</button>
    <button class="icon" id="b-panel" title="Show / hide the audio panel (A)">${icon('panel')}</button>
    <button class="icon" id="b-full" title="Maximize editor (F) — hide other VS Code editors and panels">${icon('full')}</button>
    <button class="icon" id="b-theme" title="Theme">${icon('auto')}</button>
    <button class="icon" id="b-help" title="Keyboard shortcuts (?)">${icon('help')}</button>
  </div>
  <div id="panel">
    <div id="timeline">
      <div id="lanebar">
        <div id="lane-primary">
        <div class="lgroup" title="Which lanes to show (1 / 2 / 3)">
          <div class="seg" id="lane-toggle">
            <button data-lane="wave" title="Waveform (1)"><span class="long">Waveform</span><span class="short">Wave</span></button>
            <button data-lane="spec" title="Spectrogram (2)"><span class="long">Spectrogram</span><span class="short">Spec</span></button>
            <button data-lane="loud" title="Loudness (3)"><span class="long">Loudness</span><span class="short">LUFS</span></button>
          </div>
        </div>
        <button class="btn" id="b-lane-tools" aria-controls="lane-tools" aria-expanded="false">Tools</button>
        </div>
        <div id="lane-tools" role="group" aria-label="Timeline tools">
        <div class="lgroup">
          <span class="glabel">Wave</span>
          <div class="seg" id="wave-scale" title="Waveform amplitude scale"><button data-v="lin" title="Linear amplitude">Lin</button><button data-v="db" title="Logarithmic (dBFS) amplitude">dB</button></div>
        </div>
        <div class="lgroup" id="spectrogram-tools">
          <span class="glabel">Spectrogram</span>
          <div class="seg" id="spec-mode" title="Spectrogram frequency scale (S)">
            <button data-v="mel" title="Mel spectrogram: 128 mel bands (HTK), as in torchaudio MelSpectrogram">Mel</button>
            <button data-v="linear" title="Linear STFT spectrogram: FFT bins on a linear frequency axis">Linear</button>
            <button data-v="log" title="STFT spectrogram on a logarithmic frequency axis">Log</button>
          </div>
          <select class="select" id="cmap" title="Spectrogram colors (perceptually uniform colormaps)">
            <option value="palette">Palette</option><option value="magma">Magma</option><option value="inferno">Inferno</option><option value="viridis">Viridis</option><option value="cividis">Cividis</option><option value="gray">Gray</option>
          </select>
          <span class="range-pair" id="db-range" title="Spectrogram range">
            <input type="range" class="narrow" id="db-floor" min="-140" max="-40" step="1">
            <input type="range" class="narrow" id="db-ceil" min="-60" max="0" step="1">
          </span>
        </div>
        <div class="lgroup" id="selgroup" title="Selection: type seconds (12.5) or a time (1:02.5, 00:01:02.500), Enter to apply">
          <span class="glabel">Selection</span>
          <input class="tin" id="sel-in" spellcheck="false" placeholder="start · 12.5" aria-label="Selection start">
          <span class="arrow">→</span>
          <input class="tin" id="sel-out" spellcheck="false" placeholder="end · 1:02.5" aria-label="Selection end">
          <span class="sellen" id="sel-len"></span>
          <span class="tin-hint"><b>Type a time, then Enter</b><br>seconds <code>12.5</code> <code>12.5s</code> · minutes <code>1:02.5</code> · hours <code>00:01:02.500</code></span>
        </div>
        <span id="progress"><span id="progress-text">Analyzing</span><span class="bar"><i></i></span></span>
        <span id="selinfo"></span>
        <div class="spacer"></div>
        <div class="lgroup" title="Time zoom (wheel, + / −)">
          <span class="glabel">Time</span>
          <div class="stepper">
            <button id="b-zout" title="Zoom out (−)">−</button><span class="zoomread" id="zoomread" title="Time zoom · click to fit"></span><button id="b-zin" title="Zoom in (+)">+</button>
          </div>
          <button class="btn" id="b-zsel" title="Zoom to the selection (Z)">To selection</button>
          <button class="btn" id="b-fit" title="Show the whole file and reset the height zoom (0)">Fit</button>
          <button class="btn" id="b-follow" title="While playing, scroll the timeline to keep the playhead in view (only matters when zoomed in)">Follow</button>
        </div>
        <div class="lgroup" title="Height zoom: waveform gain and spectrogram frequency band (Alt+wheel, or wheel over the left scale)">
          <span class="glabel">Height</span>
          <div class="stepper">
            <button id="b-vout" title="Less height zoom">−</button><span class="zoomread" id="vzoomread" title="Waveform gain · click to reset"></span><button id="b-vin" title="More height zoom">+</button>
          </div>
        </div>
        </div>
      </div>
      <div id="lanes"><canvas id="static"></canvas><canvas id="overlay"></canvas><div id="hover"></div><div id="empty"></div></div>
      <canvas id="overview" title="Overview: drag to scroll"></canvas>
    </div>
    <aside id="side">
      <div id="tabs"><div class="seg">
        <button data-tab="levels">Levels</button><button data-tab="spectrum">Spectrum</button>
        <button data-tab="info">Info</button><button data-tab="mixer">Mixer</button>
      </div><button class="icon collapse" id="b-side-close" title="Collapse the side panel" aria-controls="side">${icon('chevR')}</button></div>
      <div class="tab" id="tab-levels">
        <canvas id="meters" title="Click to reset the peak hold"></canvas>
        <div class="eyebrow">Phase correlation</div>
        <canvas id="corr"></canvas>
        <div class="eyebrow">File loudness · EBU R128</div>
        <div class="stats" id="loudstats"></div>
      </div>
      <div class="tab" id="tab-spectrum">
        <canvas id="spectrum"></canvas>
        <div class="row">
          <canvas id="scope" title="Phase scope (vertical = mono, horizontal = out of phase)"></canvas>
          <div class="col">
            <div class="row"><span class="hint lbl">FFT</span>
              <select class="select" id="fft">${[2048, 4096, 8192, 16384, 32768].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></div>
            <div class="row"><span class="hint lbl">Peak</span><button class="btn" id="b-hold">Hold</button></div>
            <div class="kv"><dt>Dominant</dt><dd id="dominant">—</dd><dt>Cursor</dt><dd id="spec-cursor">—</dd></div>
          </div>
        </div>
      </div>
      <div class="tab" id="tab-info"><div id="info"></div></div>
      <div class="tab" id="tab-mixer">
        <div class="row">
          <button class="btn" id="b-mono" title="Sum every channel to mono">Mono</button>
          <button class="btn" id="b-swap" title="Swap left and right">Swap L/R</button>
          <div class="spacer"></div>
          <button class="btn" id="b-reset">Reset</button>
        </div>
        <div id="strips"></div>
        <div class="hint">M mute · S solo · Ø polarity · trim −24…+12 dB. Affects playback only, not the file.</div>
        <div class="hint" id="out-hint"></div>
      </div>
    </aside>
    <div id="side-rail">
      <button class="icon" id="b-side-open" title="Expand the side panel" aria-controls="side" aria-expanded="false">${icon('chevL')}</button>
      <span class="vlabel" id="side-rail-label">Levels</span>
    </div>
  </div>
  <div id="ctxmenu" role="menu"></div>
  <div id="themepop" role="dialog" aria-label="Theme"></div>
  <div id="help"><div class="card">
    <h2>Keyboard shortcuts</h2>
    <div class="keys">
      <kbd>Space</kbd><span>Play / pause</span><kbd>K</kbd><span>Play / pause</span>
      <kbd>J</kbd><span>Back 5 s</span><kbd>L</kbd><span>Forward 5 s</span>
      <kbd>←</kbd><span>Back 1 s (Shift: 10 s)</span><kbd>→</kbd><span>Forward 1 s (Shift: 10 s)</span>
      <kbd>,</kbd><span>Previous frame</span><kbd>.</kbd><span>Next frame</span>
      <kbd>Home</kbd><span>Start</span><kbd>End</kbd><span>End</span>
      <kbd>I</kbd><span>Selection start</span><kbd>O</kbd><span>Selection end</span>
      <kbd>Esc</kbd><span>Clear selection</span><kbd>R</kbd><span>Loop on / off</span>
      <kbd>Shift R</kbd><span>Loop the selection</span><kbd>Alt wheel</kbd><span>Vertical zoom</span>
      <kbd>Right-click</kbd><span>Timeline menu</span><kbd>S</kbd><span>Spectrogram scale</span>
      <kbd>M</kbd><span>Mute</span><kbd>↑ ↓</kbd><span>Volume ±1 dB</span>
      <kbd>[ ]</kbd><span>Speed down / up</span><kbd>A</kbd><span>Audio panel</span>
      <kbd>+ −</kbd><span>Zoom</span><kbd>0</kbd><span>Zoom to fit</span>
      <kbd>Z</kbd><span>Zoom to selection</span><kbd>1 2 3</kbd><span>Toggle lanes</span>
      <kbd>F</kbd><span>Maximize editor</span><kbd>?</kbd><span>This help</span>
    </div>
    <p class="hint foot">Timeline: click to seek · drag to select · Shift-click to extend · double-click to zoom ·
      wheel to zoom · Shift-wheel, horizontal scroll or dragging the ruler pans · drag the playhead to scrub ·
      selecting a range opens its menu (play, loop, zoom, export) · right-click for the same menu ·
      Alt-wheel (or wheel over the left scale) zooms the waveform gain / spectrogram band · double-click the scale to reset.</p>
  </div></div>`);

  const panel = $('panel'), timeline = $('timeline'), lanesEl = $('lanes'), staticC = $('static'), overlayC = $('overlay'), overviewC = $('overview');
  const hoverEl = $('hover'), emptyEl = $('empty');

  // ------------------------------------------------------------------ analysis model
  const A = {
    header: null, ch: 0, peaks: new Int16Array(0), buckets: 0, mel: new Uint8Array(0), lin: new Uint8Array(0), melFrames: 0,
    mom: new Float32Array(0), st: new Float32Array(0), loud: 0, stats: null,
    state: 'waiting', message: '', seconds: 0,
  };
  let mediaInfo = null, canExport = false, remote = '';
  /** @type {{a: number, b: number} | null} */
  let sel = null;
  const view = { t0: 0, t1: 1 };
  let dirtyStatic = true, dirtyOverview = true, lastStaticDraw = 0;

  const duration = () => (video.duration > 0 && Number.isFinite(video.duration) ? video.duration : (A.header ? A.header.duration : 0));

  function grow(arr, need) {
    if (need <= arr.length) { return arr; }
    const next = new arr.constructor(Math.max(need, Math.ceil(arr.length * 1.5)));
    next.set(arr);
    return next;
  }

  function ingestHeader(h) {
    A.header = h;
    A.ch = h.channels;
    A.peaks = new Int16Array(Math.ceil(h.duration * h.bucketsPerSec + 64) * h.channels * 3);
    A.mel = new Uint8Array(Math.ceil(h.duration / h.melHopSec + 64) * h.melBins);
    A.lin = new Uint8Array(h.linBins ? Math.ceil(h.duration / h.melHopSec + 64) * h.linBins : 0);
    A.mom = new Float32Array(Math.ceil(h.duration / h.loudHopSec + 64));
    A.st = new Float32Array(A.mom.length);
    A.buckets = A.melFrames = A.loud = 0;
    A.stats = null;
    A.state = 'running';
    configureChannels();
    if (!(view.t1 > view.t0) || view.t1 <= 1) { fit(); }
    updateProgress();
    renderInfo();
    dirtyStatic = dirtyOverview = true;
  }

  function ingestDelta(d) {
    const h = A.header;
    if (!h) { return; }
    const peaks = toTyped(d.peaks, Int16Array), mel = toTyped(d.mel, Uint8Array), lin = toTyped(d.lin, Uint8Array);
    const mom = toTyped(d.momentary, Float32Array), st = toTyped(d.shortTerm, Float32Array);
    const stride = h.channels * 3;
    A.peaks = grow(A.peaks, d.peaksFrom * stride + peaks.length);
    A.peaks.set(peaks, d.peaksFrom * stride);
    A.buckets = Math.max(A.buckets, d.peaksFrom + peaks.length / stride);
    A.mel = grow(A.mel, d.melFrom * h.melBins + mel.length);
    A.mel.set(mel, d.melFrom * h.melBins);
    if (h.linBins && lin.length) {
      A.lin = grow(A.lin, d.melFrom * h.linBins + lin.length);
      A.lin.set(lin, d.melFrom * h.linBins);
    }
    const frames = mel.length / h.melBins;
    A.melFrames = Math.max(A.melFrames, d.melFrom + frames);
    A.mom = grow(A.mom, d.loudFrom + mom.length);
    A.st = grow(A.st, d.loudFrom + st.length);
    A.mom.set(mom, d.loudFrom);
    A.st.set(st, d.loudFrom);
    A.loud = Math.max(A.loud, d.loudFrom + mom.length);
    A.seconds = d.seconds || 0;
    updateProgress();
    dirtyStatic = dirtyOverview = true;
  }

  function ingestDone(stats) {
    A.stats = stats;
    A.state = 'done';
    updateProgress();
    renderLoudStats();
    renderInfo();
    dirtyStatic = dirtyOverview = true;
  }

  function setAnalysisState(state, message = '') {
    A.state = state;
    A.message = message;
    updateProgress();
    dirtyStatic = true;
  }

  function updateProgress() {
    const el = $('progress');
    const running = A.state === 'running' || A.state === 'waiting';
    el.classList.toggle('show', running && A.state === 'running');
    const d = duration() || (A.header && A.header.duration) || 1;
    const pct = clamp(A.seconds / d, 0, 1);
    $('progress-text').textContent = `Analyzing ${Math.round(pct * 100)}%`;
    el.querySelector('i').style.width = `${pct * 100}%`;
    let msg = '';
    if (A.state === 'waiting') { msg = 'Waiting for audio analysis…'; }
    else if (A.state === 'none') { msg = 'This file has no audio track.'; }
    else if (A.state === 'disabled') { msg = 'Audio analysis is off (videoPlayer.analysis).'; }
    else if (A.state === 'unavailable') { msg = A.message; }
    else if (A.state === 'error') { msg = `Analysis failed: ${A.message}`; }
    emptyEl.textContent = msg;
    emptyEl.style.display = msg ? 'grid' : 'none';
  }

  // ------------------------------------------------------------------ spectrogram image
  // Perceptually uniform sequential colormaps (matplotlib magma / inferno / viridis / cividis), 10 stops each.
  const CMAPS = {
    magma: ['#000004', '#180f3d', '#440f76', '#721f81', '#9e2f7f', '#cd4071', '#f1605d', '#fd9668', '#feca8d', '#fcfdbf'],
    inferno: ['#000004', '#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4'],
    viridis: ['#440154', '#482878', '#3e4a89', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
    cividis: ['#00224e', '#123570', '#3b496c', '#575d6d', '#707173', '#8a8779', '#a69d75', '#c4b56c', '#e4cf5b', '#fee838'],
    gray: ['#000000', '#ffffff'],
  };
  // Gray runs light-to-dark on a light page (quiet = paper); the others are already ordered dark → light.
  const CMAPS_LIGHT = { gray: ['#ffffff', '#111111'] };
  let lut = new Uint8ClampedArray(256 * 4);
  function hex(c) { return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); }
  function buildLut() {
    const pal = window.VideoPlayerPalettes.PALETTES[ui.palette] || window.VideoPlayerPalettes.PALETTES.tide;
    const stops = (ui.colormap === 'palette' ? pal.cmap : (theme === 'light' && CMAPS_LIGHT[ui.colormap]) || CMAPS[ui.colormap] || CMAPS.magma).map(hex);
    const floor = ui.dbFloor, ceil = Math.max(ui.dbFloor + 10, ui.dbCeil);
    const out = new Uint8ClampedArray(256 * 4);
    for (let b = 0; b < 256; b++) {
      const db = (b * 120) / 255 - 120;
      const v = clamp((db - floor) / (ceil - floor), 0, 1);
      const x = v * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
      for (let k = 0; k < 3; k++) { out[b * 4 + k] = stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f; }
      out[b * 4 + 3] = 255;
    }
    lut = out;
    const t = `Spectrogram range ${ui.dbFloor} … ${ui.dbCeil} dB (floor / ceiling)`;
    $('db-floor').title = t;
    $('db-ceil').title = t;
  }
  function repaintMel() { dirtyStatic = true; }

  // ------------------------------------------------------------------ canvas sizing
  function fitCanvas(c) {
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w: r.width, h: r.height };
  }
  const ro = new ResizeObserver(() => { dirtyStatic = dirtyOverview = true; });
  [lanesEl, overviewC, $('meters'), $('spectrum'), $('scope'), $('corr')].forEach((el) => ro.observe(el));

  // ------------------------------------------------------------------ timeline geometry
  const RULER = 22, GUTTER = 46;
  function layout(w, h) {
    const lanes = [];
    const on = ['wave', 'spec', 'loud'].filter((k) => ui.lanes[k]);
    const avail = h - RULER;
    const loudH = on.includes('loud') ? Math.min(96, Math.max(48, avail * 0.24)) : 0;
    const flex = on.filter((k) => k !== 'loud');
    const weights = { wave: A.ch > 4 ? 1.3 : 1, spec: 1.1 };
    const totalW = flex.reduce((s, k) => s + weights[k], 0) || 1;
    let y = RULER;
    for (const k of on) {
      const lh = k === 'loud' ? loudH : ((avail - loudH) * weights[k]) / totalW;
      lanes.push({ kind: k, y, h: lh });
      y += lh;
    }
    return { w, h, plotX: GUTTER, plotW: Math.max(1, w - GUTTER), lanes };
  }
  let geo = layout(1, 1);
  const tToX = (t) => geo.plotX + ((t - view.t0) / (view.t1 - view.t0)) * geo.plotW;
  const xToT = (x) => view.t0 + ((x - geo.plotX) / geo.plotW) * (view.t1 - view.t0);

  /**
   * Narrowest view. With ffmpeg the raw samples are fetched for deep zoom, so the limit is a few
   * dozen samples across the plot (like Audition's sample-level view); otherwise the analysis
   * buckets are the finest data, so stop at 20 of them.
   */
  function minSpan() {
    const d = duration() || 1, h = A.header;
    if (!h) { return Math.min(0.05, d); }
    return Math.min(d, rawAvailable() ? MIN_SAMPLES / h.sampleRate : 20 / h.bucketsPerSec);
  }
  function setView(t0, t1) {
    const d = duration() || 1;
    let span = clamp(t1 - t0, minSpan(), d);
    t0 = clamp(t0, 0, Math.max(0, d - span));
    view.t0 = t0;
    view.t1 = t0 + span;
    dirtyStatic = true;
    updateZoomRead();
  }
  function updateZoomRead() {
    const d = duration();
    const z = d ? d / (view.t1 - view.t0) : 1;
    const el = document.getElementById('zoomread');
    if (el) { el.textContent = `${z < 10 ? z.toFixed(1).replace(/\.0$/, '') : z < 10000 ? Math.round(z) : `${Math.round(z / 1000)}k`}×`; }
    const v = document.getElementById('vzoomread');
    if (v) {
      const band = ui.specLo > 0 || ui.specHi < 1;
      v.textContent = ui.ampZoom > 1 ? `+${(20 * Math.log10(ui.ampZoom)).toFixed(0)} dB` : band ? 'band' : '1×';
    }
  }
  /**
   * Vertical zoom. factor < 1 zooms in. kind: 'wave' (gain), 'spec' (frequency band) or 'both'.
   * at: fraction 0…1 from the bottom of the spectrogram lane to zoom around.
   */
  function vZoom(factor, kind = 'both', at) {
    if (kind === 'wave' || kind === 'both') {
      ui.ampZoom = clamp(ui.ampZoom / factor, 1, 64);
      if (ui.ampZoom < 1.02) { ui.ampZoom = 1; }
    }
    if (kind === 'spec' || kind === 'both') {
      const span = ui.specHi - ui.specLo;
      const ns = clamp(span * factor, 0.04, 1);
      const c = ui.specLo + (at ?? 0.5) * span;
      let lo = c - (c - ui.specLo) * (ns / span);
      lo = clamp(lo, 0, 1 - ns);
      ui.specLo = lo;
      ui.specHi = ns >= 0.999 ? 1 : lo + ns;
      if (ns >= 0.999) { ui.specLo = 0; }
    }
    save();
    updateZoomRead();
    dirtyStatic = true;
  }
  function resetVZoom(kind = 'both') {
    if (kind === 'wave' || kind === 'both') { ui.ampZoom = 1; }
    if (kind === 'spec' || kind === 'both') { ui.specLo = 0; ui.specHi = 1; }
    save();
    updateZoomRead();
    dirtyStatic = true;
  }
  function fit() { setView(0, duration() || 1); }
  function zoom(factor, at) {
    const span = view.t1 - view.t0;
    const c = at ?? (video.currentTime >= view.t0 && video.currentTime <= view.t1 ? video.currentTime : (view.t0 + view.t1) / 2);
    // Clamp the new span first so the point under the cursor stays put; at the limit, do nothing
    // (setView would otherwise widen the span around the shifted start and the view would jump).
    const ns = clamp(span * factor, minSpan(), duration() || 1);
    if (Math.abs(ns - span) <= span * 1e-9) { return; }
    const f = (c - view.t0) / span;
    setView(c - ns * f, c - ns * f + ns);
  }

  // ------------------------------------------------------------------ raw samples (sample-level zoom)
  // The analysis keeps min/max/RMS per bucket (≤ 400 per second). Once a bucket is wider than a
  // pixel, the host decodes the visible range (plus a margin) with ffmpeg and sends the samples;
  const MIN_SAMPLES = 24; // narrowest view, in samples across the plot
  const RAW_MAX = 1 << 20; // frames per request
  const RAW = { start: 0, end: 0, n: 0, ch: 0, data: null, seq: 0, want: null, timer: 0, failed: false };
  const rawAvailable = () => canExport && !!A.header && A.buckets > 0 && !RAW.failed;
  const totalFrames = () => Math.ceil((duration() || 0) * (A.header ? A.header.sampleRate : 48000));
  /** True when buckets are too coarse for the view (a bucket spans more than a pixel). */
  const wantRaw = () => !!A.header && ((view.t1 - view.t0) / geo.plotW) * A.header.bucketsPerSec < 1;
  /** Frame range of the view, with a sample of margin for the connecting lines. */
  function viewFrames() {
    const sr = A.header.sampleRate;
    return [Math.max(0, Math.floor(view.t0 * sr) - 1), Math.min(totalFrames(), Math.ceil(view.t1 * sr) + 2)];
  }
  const rawCovers = ([f0, f1]) => !!RAW.data && f0 >= RAW.start && f1 <= RAW.end;
  function ensureRaw() {
    if (!rawAvailable() || !wantRaw()) { return; }
    const [f0, f1] = viewFrames();
    if (rawCovers([f0, f1]) || (RAW.want && f0 >= RAW.want.start && f1 <= RAW.want.end)) { return; }
    clearTimeout(RAW.timer);
    RAW.timer = setTimeout(() => {
      if (!wantRaw()) { return; }
      const [a, b] = viewFrames(), span = b - a;
      const win = Math.min(RAW_MAX, Math.max(span * 3, 4096));
      const start = Math.max(0, Math.min(Math.floor((a + b) / 2 - win / 2), totalFrames() - win));
      const end = Math.min(totalFrames(), start + win);
      const id = ++RAW.seq, ch = A.header.channels;
      RAW.want = { id, start, end };
      vscode.postMessage({ type: 'samples', id, start, end, sampleRate: A.header.sampleRate, channels: ch });
    }, 60);
  }
  function ingestRaw(msg) {
    if (!RAW.want || msg.id !== RAW.want.id) { return; }
    const want = RAW.want;
    RAW.want = null;
    if (msg.error) { RAW.failed = true; console.warn('[video-player] sample fetch failed:', msg.error); dirtyStatic = true; return; }
    RAW.data = toTyped(msg.data, Float32Array);
    RAW.ch = msg.channels;
    RAW.start = want.start;
    RAW.end = want.end; // decoded frames may stop short at the end of the file; treat the rest as empty
    RAW.n = Math.floor(RAW.data.length / RAW.ch);
    dirtyStatic = true;
  }
  /** Sample value at frame i (null outside the fetched window). */
  const rawAt = (i, c) => { const k = i - RAW.start; return k >= 0 && k < RAW.n ? RAW.data[k * RAW.ch + c] : null; };

  // ------------------------------------------------------------------ drawing: static lanes
  // Canvas colors come from the CSS variables so the canvases follow the theme.
  let COL = {};
  function readPalette() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    COL = {
      canvas: v('--canvas'), s1: v('--surface-1'), s2: v('--surface-2'), s3: v('--surface-3'),
      hair: v('--hairline'), hair2: v('--hairline-strong'), ink: v('--ink'), muted: v('--ink-muted'),
      subtle: v('--ink-subtle'), tert: v('--ink-tertiary'), primary: v('--primary'), hover: v('--primary-hover'),
      danger: v('--danger'), warn: v('--warn'), grid: v('--cv-grid'), gridSoft: v('--cv-grid-soft'),
      peak: v('--cv-peak'), rms: v('--cv-rms'), sel: v('--cv-sel'), selEdge: v('--cv-sel-edge'), onPrimary: v('--on-primary'), hoverLine: v('--cv-hover'), dim: v('--cv-dim'),
      labelBg: v('--cv-label-bg'), int: v('--cv-int'), mom: v('--cv-mom'), loud: v('--cv-loud'), spec: v('--cv-spec'),
      good: v('--success'),
    };
  }

  // ------------------------------------------------------------------ theme (auto follows VS Code)
  let theme = 'dark';
  function vscodeTheme() {
    const c = document.body.classList;
    return c.contains('vscode-light') || c.contains('vscode-high-contrast-light') ? 'light' : 'dark';
  }
  function applyTheme() {
    theme = ui.theme === 'auto' ? vscodeTheme() : ui.theme;
    document.documentElement.dataset.theme = theme;
    const PV = window.VideoPlayerPalettes;
    if (!PV.PALETTES[ui.palette]) { ui.palette = 'tide'; }
    const vars = PV.vars(ui.palette, theme), st = document.documentElement.style;
    for (const k of applyTheme.keys || []) { if (!(k in vars)) { st.removeProperty(k); } }
    for (const [k, val] of Object.entries(vars)) { st.setProperty(k, val); }
    applyTheme.keys = Object.keys(vars);
    readPalette();
    const label = `${PV.PALETTES[ui.palette].name} · ${{ auto: `auto (following VS Code — ${theme})`, dark: 'dark', light: 'light' }[ui.theme]}`;
    $('b-theme').innerHTML = icon(ui.theme === 'auto' ? 'auto' : ui.theme === 'dark' ? 'moon' : 'sun');
    $('b-theme').title = `Theme: ${label} · click to change`;
    if ($('themepop').classList.contains('show')) { renderThemePop(); }
    buildLut();
    repaintMel();
    dirtyStatic = dirtyOverview = true;
  }
  new MutationObserver(() => { if (ui.theme === 'auto' && vscodeTheme() !== theme) { applyTheme(); } })
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
  // Theme picker: mode (auto / dark / light) + palette.
  const themePop = $('themepop');
  function renderThemePop() {
    const PV = window.VideoPlayerPalettes;
    const modes = [['auto', 'Auto'], ['dark', 'Dark'], ['light', 'Light']]
      .map(([k, l]) => `<button data-mode="${k}" class="${ui.theme === k ? 'on' : ''}">${l}</button>`).join('');
    const pals = Object.entries(PV.PALETTES).map(([id, p]) =>
      `<button class="pal ${ui.palette === id ? 'on' : ''}" data-pal="${id}"><span class="sw">${p.swatch.map((c) => `<i data-c="${c}"></i>`).join('')}</span>${esc(p.name)}${ui.palette === id ? '<span class="chk">✓</span>' : ''}</button>`).join('');
    themePop.innerHTML = `<div class="eyebrow">Mode</div><div class="seg">${modes}</div><div class="eyebrow">Palette</div>${pals}`;
    // CSP forbids inline style attributes; color the swatches from script
    themePop.querySelectorAll('.sw i').forEach((i) => { i.style.background = i.dataset.c; });
  }
  $('b-theme').onclick = (e) => {
    e.stopPropagation();
    if (themePop.classList.contains('show')) { themePop.classList.remove('show'); return; }
    renderThemePop();
    themePop.classList.add('show');
    const r = $('b-theme').getBoundingClientRect(), pr = themePop.getBoundingClientRect();
    themePop.style.left = `${Math.round(clamp(r.right - pr.width, 4, window.innerWidth - pr.width - 4))}px`;
    themePop.style.top = `${Math.round(clamp(r.bottom + 6 + pr.height > window.innerHeight ? r.top - pr.height - 6 : r.bottom + 6, 4, Math.max(4, window.innerHeight - pr.height - 4)))}px`;
  };
  themePop.addEventListener('pointerdown', (e) => e.stopPropagation());
  themePop.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) { return; }
    if (b.dataset.mode) { ui.theme = b.dataset.mode; }
    if (b.dataset.pal) { ui.palette = b.dataset.pal; }
    save();
    applyTheme();
  });
  window.addEventListener('pointerdown', () => themePop.classList.remove('show'));
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { themePop.classList.remove('show'); } });
  const MONO = '10.5px "Plex Mono", ui-monospace, "Cascadia Mono", Consolas, monospace';
  const MONO_B = `600 ${MONO}`;

  function niceStep(span, px) {
    const target = span / Math.max(1, px / 90);
    const steps = [0.00001, 0.00002, 0.00005, 0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    return steps.find((s) => s >= target) || 3600;
  }

  /** Decimals that show a ruler step exactly (1 s → 0, 0.05 → 2, 0.00002 → 5). */
  const rulerDecimals = (step) => clamp(Math.ceil(-Math.log10(step) - 1e-9), 0, 5);
  let waveMode = 'buckets'; // 'buckets' | 'raw' (several samples per pixel) | 'points' (sample dots)

  function drawStatic() {
    const { g, w, h } = fitCanvas(staticC);
    geo = layout(w, h);
    g.fillStyle = COL.s1;
    g.fillRect(0, 0, w, h);
    drawRuler(g, w);
    for (const lane of geo.lanes) {
      g.save();
      g.beginPath();
      g.rect(0, lane.y, w, lane.h);
      g.clip();
      if (lane.kind === 'wave') { drawWave(g, lane); }
      else if (lane.kind === 'spec') { drawSpec(g, lane); }
      else { drawLoud(g, lane); }
      g.restore();
      g.fillStyle = COL.hair;
      g.fillRect(0, lane.y, w, 1);
    }
    g.fillStyle = COL.hair;
    g.fillRect(GUTTER - 1, RULER, 1, h - RULER);
    lastStaticDraw = performance.now();
  }

  function drawRuler(g, w) {
    g.fillStyle = COL.s2;
    g.fillRect(0, 0, w, RULER);
    const span = view.t1 - view.t0;
    const step = niceStep(span, geo.plotW);
    const minor = step / 5;
    const dec = rulerDecimals(step);
    const hours = duration() >= 3600;
    g.font = MONO;
    g.textBaseline = 'middle';
    // integer tick index: at 10 µs steps an accumulated t drifts and majors go missing
    for (let k = Math.floor(view.t0 / minor), k1 = Math.ceil(view.t1 / minor) + 1; k <= k1; k++) {
      const t = k * minor;
      const x = Math.round(tToX(t)) + 0.5;
      if (x < GUTTER) { continue; }
      const major = k % 5 === 0;
      g.fillStyle = major ? COL.tert : COL.hair2;
      g.fillRect(x, major ? 10 : 16, 1, major ? 12 : 6);
      if (major) {
        g.fillStyle = COL.subtle;
        g.fillText(fmtTime(Math.max(0, t), dec, hours), x + 4, 8);
      }
    }
    g.fillStyle = COL.s2;
    g.fillRect(0, 0, GUTTER - 1, RULER);
    g.fillStyle = COL.tert;
    g.fillText(A.header ? `${(A.header.sampleRate / 1000).toFixed(1)}k` : '', 6, 11);
  }

  function laneLabel(g, text, y) {
    g.font = MONO;
    g.fillStyle = COL.subtle;
    g.textBaseline = 'middle';
    g.fillText(text, 6, y);
  }

  // Vertical zoom: waveform gain (×1…×64) applied before the lin / dB mapping.
  const ampMap = (v) => {
    const x = v * ui.ampZoom;
    if (ui.waveScale !== 'db') { return clamp(x, -1, 1); }
    const a = Math.abs(x);
    if (a < 1e-6) { return 0; }
    return Math.sign(x) * clamp((20 * Math.log10(a) + 60) / 60, 0, 1);
  };
  /** Fraction of the half-lane height where `db` dBFS sits (null if off-scale). */
  const dbFrac = (db) => {
    const f = ui.waveScale === 'db' ? (db + 20 * Math.log10(ui.ampZoom) + 60) / 60 : Math.pow(10, db / 20) * ui.ampZoom;
    return f > 0 && f <= 1.0001 ? f : null;
  };
  /** Inverse: dBFS at a fraction of the half-lane height. */
  const fracDb = (f) => {
    f = Math.abs(f);
    if (ui.waveScale === 'db') { return f * 60 - 60 - 20 * Math.log10(ui.ampZoom); }
    return dbOf(f / ui.ampZoom);
  };
  const SMPL = 32768; // 16-bit full scale, for sample-value readouts
  const toSmpl = (v) => clamp(Math.round(v * SMPL), -32768, 32767);
  const fmtSmpl = (n) => String(n).replace('-', '−');
  const WAVE_TICKS = [0, -1, -3, -6, -9, -12, -18, -24, -30, -36, -42, -48, -54, -60, -72, -84, -96];

  function drawWave(g, lane) {
    const h = A.header;
    if (!h || !A.buckets) { laneLabel(g, 'wave', lane.y + lane.h / 2); return; }
    const ch = h.channels, stride = ch * 3, bps = h.bucketsPerSec;
    const chH = lane.h / ch;
    const names = h.names || AN.channelNames(h.layout, ch);
    const W = Math.ceil(geo.plotW);
    const tPerPx = (view.t1 - view.t0) / geo.plotW;
    const sr = h.sampleRate, spp = tPerPx * sr; // samples per pixel
    ensureRaw();
    const raw = wantRaw() && RAW.ch === ch && rawCovers(viewFrames());
    waveMode = raw ? (spp < 1 ? 'points' : 'raw') : 'buckets';
    g.font = MONO;
    g.textBaseline = 'middle';
    for (let c = 0; c < ch; c++) {
      const top = lane.y + c * chH, mid = top + chH / 2, half = chH / 2 - 3;
      if (c > 0) { g.fillStyle = COL.hair2; g.fillRect(0, Math.round(top), geo.w, 1); }
      // dB scale: grid lines across the plot, labels in the gutter (upper half; lower too when tall)
      g.fillStyle = COL.grid;
      g.fillRect(GUTTER, Math.round(mid), geo.plotW, 1);
      let prevDy = Infinity;
      g.textAlign = 'right';
      const smplAxis = waveMode !== 'buckets' && ui.waveScale === 'lin';
      if (smplAxis) {
        // sample level, linear: 16-bit sample values like Audition (±32768 full scale)
        const full = SMPL / ui.ampZoom, pxPer = half / full;
        const step = [1, 2, 2.5, 5].flatMap((m) => [1, 10, 100, 1000, 10000].map((p) => m * p)).sort((a, b) => a - b)
          .find((s) => s * pxPer >= 18) || 10000;
        for (let k = 0; k * step <= full + 1e-9; k++) {
          const dy = k * step * pxPer;
          for (const [y, sgn] of k ? [[Math.round(mid - dy), 1], [Math.round(mid + dy), -1]] : [[Math.round(mid), 1]]) {
            if (k) { g.fillStyle = COL.gridSoft; g.fillRect(GUTTER, y, geo.plotW, 1); }
            g.fillStyle = COL.hair2;
            g.fillRect(GUTTER - 4, y, 4, 1);
            g.fillStyle = COL.tert;
            g.fillText(fmtSmpl(sgn * k * step), GUTTER - 6, clamp(y, top + 6, top + chH - 6));
          }
        }
      }
      for (const db of smplAxis ? [] : WAVE_TICKS) {
        const f = dbFrac(db);
        if (f == null) { continue; }
        const dy = f * half;
        if (dy < 10 || prevDy - dy < 11) { continue; }
        prevDy = dy;
        for (const y of [Math.round(mid - dy), Math.round(mid + dy)]) {
          g.fillStyle = COL.gridSoft;
          g.fillRect(GUTTER, y, geo.plotW, 1);
          g.fillStyle = COL.hair2;
          g.fillRect(GUTTER - 4, y, 4, 1);
        }
        g.fillStyle = COL.tert;
        const label = String(db).replace('-', '−');
        g.fillText(label, GUTTER - 6, Math.max(top + 6, mid - dy));
        if (half >= 56) { g.fillText(label, GUTTER - 6, Math.min(top + chH - 6, mid + dy)); }
      }
      g.textAlign = 'left';
      g.font = MONO_B;
      if (smplAxis) {
        // the gutter holds the sample scale: channel name goes inside the plot, top left
        const nm = names[c] || `Ch${c + 1}`, tw = g.measureText(nm).width;
        g.fillStyle = COL.labelBg;
        g.fillRect(GUTTER + 4, top + 3, tw + 8, 14);
        g.fillStyle = COL.muted;
        g.fillText(nm, GUTTER + 8, top + 10);
      } else {
        g.fillStyle = COL.muted;
        g.fillText(names[c] || `Ch${c + 1}`, 5, mid);
      }
      g.font = MONO;
      if (raw && spp < 1) {
        // fewer samples than pixels: a line through the samples, square dots once they are apart
        const [i0, i1] = viewFrames();
        const yOf = (v) => mid - ampMap(v) * half;
        g.save();
        g.beginPath();
        g.rect(GUTTER, top, geo.plotW, chH); // keep the line and dots out of the scale gutter
        g.clip();
        g.strokeStyle = COL.peak;
        g.lineWidth = 1.5;
        g.lineJoin = 'round';
        g.beginPath();
        let open = false;
        for (let i = i0; i < i1; i++) {
          const v = rawAt(i, c);
          if (v == null) { open = false; continue; }
          const x = tToX(i / sr), y = yOf(v);
          if (open) { g.lineTo(x, y); } else { g.moveTo(x, y); open = true; }
        }
        g.stroke();
        const pps = 1 / spp;
        if (pps >= 6) {
          const s = pps >= 16 ? 5 : 3;
          for (let i = i0; i < i1; i++) {
            const v = rawAt(i, c);
            if (v == null) { continue; }
            const x = tToX(i / sr), y = yOf(v);
            g.fillStyle = Math.abs(v) >= 0.999 ? COL.danger : COL.peak;
            g.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s);
          }
        }
        g.restore();
        continue;
      }
      if (raw) {
        // a few samples per pixel: min / max of the samples under each pixel, joined to the previous
        // pixel's last sample (as the connecting line would be), so the drawing turns into the
        // sample line smoothly as you zoom in. RMS of a handful of samples is just |v| and would fill
        // the lane, so it fades in only from ~4 to ~32 samples per pixel.
        const rmsAlpha = clamp((spp - 4) / 28, 0, 1);
        let prev = rawAt(Math.floor(view.t0 * sr) - 1, c);
        for (let x = 0; x < W; x++) {
          const ta = view.t0 + x * tPerPx, tb = ta + tPerPx;
          const s0 = Math.floor(ta * sr), s1 = Math.max(s0 + 1, Math.floor(tb * sr));
          let mn = Infinity, mx = -Infinity, sq = 0, n = 0, last = null;
          for (let i = s0; i < s1; i++) {
            const v = rawAt(i, c);
            if (v == null) { continue; }
            if (v < mn) { mn = v; }
            if (v > mx) { mx = v; }
            sq += v * v; n++; last = v;
          }
          if (!n) { prev = null; continue; }
          const clip = mx >= 0.999 || mn <= -0.999;
          if (prev != null) { mn = Math.min(mn, prev); mx = Math.max(mx, prev); }
          prev = last;
          const yHi = mid - ampMap(mx) * half, yLo = mid - ampMap(mn) * half;
          g.fillStyle = clip ? COL.danger : COL.peak;
          g.fillRect(GUTTER + x, yHi, 1, Math.max(1, yLo - yHi));
          if (rmsAlpha > 0) {
            const rr = ampMap(Math.min(Math.sqrt(sq / n), Math.max(Math.abs(mx), Math.abs(mn)))) * half;
            g.globalAlpha = rmsAlpha;
            g.fillStyle = COL.rms;
            g.fillRect(GUTTER + x, mid - rr, 1, Math.max(1, rr * 2));
            g.globalAlpha = 1;
          }
        }
        continue;
      }
      for (let x = 0; x < W; x++) {
        const ta = view.t0 + x * tPerPx, tb = ta + tPerPx;
        let b0 = Math.floor(ta * bps), b1 = Math.max(b0 + 1, Math.floor(tb * bps));
        if (b0 >= A.buckets || b1 <= 0) { continue; }
        b0 = Math.max(0, b0); b1 = Math.min(A.buckets, b1);
        let mn = 32767, mx = -32767, rms = 0;
        for (let b = b0; b < b1; b++) {
          const o = b * stride + c * 3;
          const lo = A.peaks[o], hi = A.peaks[o + 1], r = A.peaks[o + 2];
          if (lo < mn) { mn = lo; }
          if (hi > mx) { mx = hi; }
          if (r > rms) { rms = r; }
        }
        const yHi = mid - ampMap(mx / 32767) * half, yLo = mid - ampMap(mn / 32767) * half;
        g.fillStyle = COL.peak;
        g.fillRect(GUTTER + x, yHi, 1, Math.max(1, yLo - yHi));
        const rr = ampMap(Math.min(rms / 32767, Math.max(Math.abs(mx), Math.abs(mn)) / 32767)) * half;
        g.fillStyle = COL.rms;
        g.fillRect(GUTTER + x, mid - rr, 1, Math.max(1, rr * 2));
      }
      // clipped buckets
      g.fillStyle = COL.danger;
      for (let x = 0; x < W; x++) {
        const ta = view.t0 + x * tPerPx;
        const b = Math.floor(ta * bps);
        if (b < 0 || b >= A.buckets) { continue; }
        const o = b * stride + c * 3;
        if (A.peaks[o + 1] >= 32700 || A.peaks[o] <= -32700) { g.fillRect(GUTTER + x, top + 1, 1, 3); }
      }
    }
    if (ui.ampZoom > 1) {
      g.fillStyle = COL.labelBg;
      const txt = `gain +${(20 * Math.log10(ui.ampZoom)).toFixed(0)} dB`;
      g.font = MONO;
      const tw = g.measureText(txt).width;
      g.fillRect(GUTTER + geo.plotW - tw - 12, lane.y + 3, tw + 8, 14);
      g.fillStyle = COL.ink;
      g.fillText(txt, GUTTER + geo.plotW - tw - 8, lane.y + 10);
    }
  }

  // ------------------------------------------------------------------ spectrogram (mel / linear / log)
  // The visible part is rendered at device resolution on every redraw, straight from the analysis
  // bytes: many frames or bins per pixel → the maximum (peaks stay visible), fewer → nearest frame,
  // bins interpolated. The vertical zoom is a band [specLo, specHi] of the axis (0 = bottom).
  /** Frequency axis for the current mode: u ∈ [0, 1] bottom → top of the full range. */
  function specAxis() {
    const h = A.header;
    const mode = ui.specMode !== 'mel' && h.linBins && A.lin.length ? ui.specMode : 'mel';
    if (mode === 'mel') {
      const m0 = AN.hzToMel(h.fmin), m1 = AN.hzToMel(h.fmax), nb = h.melBins;
      return {
        mode, data: A.mel, bins: nb, label: 'mel',
        toU: (f) => (AN.hzToMel(f) - m0) / (m1 - m0),
        fromU: (u) => AN.melToHz(m0 + u * (m1 - m0)),
        // filter b is centered on mel edge b + 1 of nb + 2 equally spaced edges
        binOf: (f) => ((AN.hzToMel(f) - m0) / (m1 - m0)) * (nb + 1) - 1,
      };
    }
    const nyq = h.linMaxHz, nb = h.linBins, binHz = nyq / nb;
    if (mode === 'linear') {
      return { mode, data: A.lin, bins: nb, label: 'Hz', toU: (f) => f / nyq, fromU: (u) => u * nyq, binOf: (f) => f / binHz };
    }
    const lo = 20, k = Math.log(nyq / lo);
    return { mode, data: A.lin, bins: nb, label: 'Hz', toU: (f) => Math.log(Math.max(f, 1e-3) / lo) / k, fromU: (u) => lo * Math.exp(u * k), binOf: (f) => f / binHz };
  }
  const specY = (f, lane, ax) => lane.y + lane.h - ((ax.toU(f) - ui.specLo) / (ui.specHi - ui.specLo)) * lane.h;
  const SPEC_TICKS = [20, 30, 50, 70, 100, 150, 200, 300, 500, 700, 1000, 1500, 2000, 3000, 5000, 7000, 10000, 15000, 20000];

  /** Byte value of a frame at a fractional bin (linear interpolation). */
  function binValue(data, base, nb, b) {
    if (b <= 0) { return data[base]; }
    if (b >= nb - 1) { return data[base + nb - 1]; }
    const i = Math.floor(b), f = b - i;
    return data[base + i] * (1 - f) + data[base + i + 1] * f;
  }

  const specImg = document.createElement('canvas');
  function renderSpec(lane) {
    const h = A.header, ax = specAxis();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(geo.plotW * dpr)), H = Math.max(1, Math.round(lane.h * dpr));
    if (specImg.width !== W || specImg.height !== H) { specImg.width = W; specImg.height = H; }
    const sg = specImg.getContext('2d');
    const img = sg.createImageData(W, H);
    const px = img.data, nb = ax.bins, data = ax.data, hop = h.melHopSec, frames = A.melFrames;
    // rows: bin range (max) or a fractional bin (interpolate)
    const rLo = new Float64Array(H), rHi = new Float64Array(H);
    const du = (ui.specHi - ui.specLo) / H;
    for (let y = 0; y < H; y++) {
      const uTop = ui.specHi - y * du, uBot = uTop - du;
      const b0 = ax.binOf(ax.fromU(uBot)), b1 = ax.binOf(ax.fromU(uTop));
      rLo[y] = b0; rHi[y] = b1;
    }
    const col = new Float32Array(H);
    const tPerPx = (view.t1 - view.t0) / W;
    // background where there is no data yet: the colormap's floor
    const bg = [lut[0], lut[1], lut[2]];
    for (let x = 0; x < W; x++) {
      const ta = view.t0 + x * tPerPx, tb = ta + tPerPx;
      let f0 = Math.floor(ta / hop), f1 = Math.floor(tb / hop);
      if (f1 <= f0) { f0 = Math.floor((ta + tb) / 2 / hop); f1 = f0 + 1; }
      f0 = Math.max(0, f0); f1 = Math.min(frames, f1);
      if (f1 <= f0) {
        for (let y = 0; y < H; y++) { const p = (y * W + x) * 4; px[p] = bg[0]; px[p + 1] = bg[1]; px[p + 2] = bg[2]; px[p + 3] = 255; }
        continue;
      }
      col.fill(0);
      const stride = Math.max(1, Math.ceil((f1 - f0) / 12));
      for (let fr = f0; fr < f1; fr += stride) {
        const base = fr * nb;
        for (let y = 0; y < H; y++) {
          const lo = rLo[y], hi = rHi[y];
          let v;
          if (hi - lo >= 1) {
            v = 0;
            const i1 = Math.min(nb - 1, Math.floor(hi));
            for (let i = Math.max(0, Math.ceil(lo)); i <= i1; i++) { if (data[base + i] > v) { v = data[base + i]; } }
            if (v === 0) { v = binValue(data, base, nb, (lo + hi) / 2); }
          } else {
            v = binValue(data, base, nb, (lo + hi) / 2);
          }
          if (v > col[y]) { col[y] = v; }
        }
      }
      for (let y = 0; y < H; y++) {
        const li = Math.round(col[y]) * 4, p = (y * W + x) * 4;
        px[p] = lut[li]; px[p + 1] = lut[li + 1]; px[p + 2] = lut[li + 2]; px[p + 3] = 255;
      }
    }
    sg.putImageData(img, 0, 0);
    return ax;
  }

  /** Level (dB) of the spectrogram at time t and frequency f, or null. */
  function specValueAt(t, f) {
    const h = A.header, ax = specAxis();
    const fr = Math.floor(t / h.melHopSec);
    if (fr < 0 || fr >= A.melFrames) { return null; }
    return (binValue(ax.data, fr * ax.bins, ax.bins, ax.binOf(f)) * 120) / 255 - 120;
  }

  function drawSpec(g, lane) {
    const h = A.header;
    g.fillStyle = COL.canvas;
    g.fillRect(GUTTER, lane.y, geo.plotW, lane.h);
    if (!h || !A.melFrames) { laneLabel(g, 'spec', lane.y + lane.h / 2); return; }
    const ax = renderSpec(lane);
    g.imageSmoothingEnabled = false;
    g.drawImage(specImg, GUTTER, lane.y, geo.plotW, lane.h);
    // frequency axis
    g.font = MONO;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    const fLo = ax.fromU(ui.specLo), fHi = ax.fromU(ui.specHi);
    let ticks;
    if (ax.mode === 'linear') {
      const pxPerHz = lane.h / Math.max(1, fHi - fLo);
      const step = [100, 200, 500, 1000, 2000, 5000, 10000].find((st) => st * pxPerHz >= 22) || 10000;
      ticks = [];
      for (let f = Math.ceil(fLo / step) * step; f <= fHi; f += step) { if (f > 0) { ticks.push(f); } }
    } else {
      ticks = SPEC_TICKS.filter((f) => f >= Math.max(fLo, h.fmin) && f <= fHi);
    }
    let lastY = Infinity;
    for (const f of ticks) {
      const y = specY(f, lane, ax);
      if (y < lane.y + 16 || y > lane.y + lane.h - 5 || lastY - y < 14) { continue; }
      lastY = y;
      g.fillStyle = 'rgba(255,255,255,0.10)';
      g.fillRect(GUTTER, Math.round(y), geo.plotW, 1);
      g.fillStyle = COL.hair2;
      g.fillRect(GUTTER - 4, Math.round(y), 4, 1);
      g.fillStyle = COL.muted;
      g.fillText(f >= 1000 ? `${+(f / 1000).toFixed(1)}k` : String(f), GUTTER - 6, y);
    }
    g.textAlign = 'left';
    g.font = MONO_B;
    g.fillStyle = COL.subtle;
    g.fillText({ mel: 'Mel', linear: 'Lin', log: 'Log' }[ax.mode], 5, lane.y + 9);
    g.font = MONO;
    if (ui.specLo > 0 || ui.specHi < 1) {
      const txt = `${fmtHz(fLo)} – ${fmtHz(fHi)}`;
      const tw = g.measureText(txt).width;
      g.fillStyle = COL.labelBg;
      g.fillRect(GUTTER + geo.plotW - tw - 12, lane.y + 3, tw + 8, 14);
      g.fillStyle = COL.ink;
      g.fillText(txt, GUTTER + geo.plotW - tw - 8, lane.y + 10);
    }
  }

  const LUFS_MIN = -60, LUFS_MAX = 0;
  function drawLoud(g, lane) {
    const h = A.header;
    const yOf = (l) => lane.y + lane.h - ((clamp(l, LUFS_MIN, LUFS_MAX) - LUFS_MIN) / (LUFS_MAX - LUFS_MIN)) * lane.h;
    g.font = MONO;
    g.textBaseline = 'middle';
    for (const ref of [-14, -23]) {
      const y = Math.round(yOf(ref)) + 0.5;
      g.fillStyle = COL.grid;
      g.fillRect(GUTTER, y, geo.plotW, 1);
      if (lane.h >= 48 && y > lane.y + 18) {
        g.fillStyle = COL.tert;
        g.textAlign = 'right';
        g.fillText(String(ref).replace('-', '−'), GUTTER - 6, y);
        g.textAlign = 'left';
      }
    }
    if (!h || !A.loud) { return; }
    const hop = h.loudHopSec;
    const series = (arr, color, width) => {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      const i0 = Math.max(0, Math.floor(view.t0 / hop) - 1), i1 = Math.min(A.loud, Math.ceil(view.t1 / hop) + 1);
      const step = Math.max(1, Math.floor((i1 - i0) / geo.plotW));
      let started = false;
      for (let i = i0; i < i1; i += step) {
        let v = arr[i];
        for (let k = 1; k < step && i + k < i1; k++) { v = Math.max(v, arr[i + k]); }
        const x = tToX((i + 0.5) * hop), y = yOf(v);
        if (!started) { g.moveTo(x, y); started = true; } else { g.lineTo(x, y); }
      }
      g.stroke();
    };
    series(A.mom, COL.mom, 1);
    series(A.st, COL.loud, 2);
    // legend (two series + reference line → never color alone)
    if (lane.h >= 40) {
      g.font = MONO;
      let lx = GUTTER + geo.plotW - 8;
      const items = [['Integrated', COL.int, true], ['Short-term 3 s', COL.loud, false], ['Momentary 400 ms', COL.mom, false]];
      g.textAlign = 'right';
      for (const [label, color, dashed] of items) {
        const tw = g.measureText(label).width;
        g.fillStyle = COL.subtle;
        g.fillText(label, lx, lane.y + lane.h - 8);
        lx -= tw + 6;
        g.strokeStyle = color;
        g.lineWidth = 2;
        g.setLineDash(dashed ? [3, 3] : []);
        g.beginPath(); g.moveTo(lx - 14, lane.y + lane.h - 8); g.lineTo(lx, lane.y + lane.h - 8); g.stroke();
        g.setLineDash([]);
        lx -= 28;
      }
      g.textAlign = 'left';
    }
    if (A.stats && A.stats.integrated != null) {
      const y = Math.round(yOf(A.stats.integrated)) + 0.5;
      g.setLineDash([4, 4]);
      g.strokeStyle = COL.int;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(GUTTER, y);
      g.lineTo(GUTTER + geo.plotW, y);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = COL.muted;
      g.font = MONO_B;
      g.fillStyle = COL.ink;
      g.fillText(`${fmtDb(A.stats.integrated)} LUFS`, GUTTER + 6, y < lane.y + lane.h - 14 ? y + 8 : y - 8);
      g.font = MONO;
    }
    laneLabel(g, 'LUFS', lane.y + Math.min(lane.h / 2, 10));
  }

  // ------------------------------------------------------------------ drawing: overlay
  let hoverX = -1;
  function drawOverlay() {
    const { g, w, h } = fitCanvas(overlayC);
    g.clearRect(0, 0, w, h);
    if (sel) {
      const x0 = Math.max(GUTTER, tToX(sel.a)), x1 = Math.min(w, tToX(sel.b));
      if (x1 > x0) {
        g.fillStyle = COL.sel;
        g.fillRect(x0, 0, x1 - x0, h);
        g.fillStyle = COL.selEdge;
        g.fillRect(x0, 0, x1 - x0, 3);
        if (tToX(sel.a) >= GUTTER) { g.fillRect(Math.round(x0), 0, 1, h); }
        if (tToX(sel.b) <= w) { g.fillRect(Math.round(x1) - 1, 0, 1, h); }
        // duration chip in the ruler, centered on the visible part of the selection
        const txt = `${fmtTime(sel.a)} – ${fmtTime(sel.b)} · ${(sel.b - sel.a).toFixed(3)} s`;
        g.font = MONO_B;
        const short = `${(sel.b - sel.a).toFixed(3)} s`;
        const label = g.measureText(txt).width + 12 <= x1 - x0 ? txt : g.measureText(short).width + 12 <= Math.max(x1 - x0, 90) ? short : '';
        if (label) {
          const tw = g.measureText(label).width;
          const cx = clamp((x0 + x1) / 2, GUTTER + tw / 2 + 6, w - tw / 2 - 6);
          g.fillStyle = COL.selEdge;
          g.beginPath();
          g.roundRect(cx - tw / 2 - 6, 4, tw + 12, 15, 4);
          g.fill();
          g.fillStyle = '#ffffff';
          g.textBaseline = 'middle';
          g.textAlign = 'center';
          g.fillText(label, cx, 12);
          g.textAlign = 'left';
        }
      }
    }
    if (hoverX >= GUTTER) {
      g.fillStyle = COL.hoverLine;
      g.fillRect(Math.round(hoverX), RULER, 1, h - RULER);
      const lane = waveMode === 'points' && geo.lanes.find((l) => l.kind === 'wave');
      if (lane && A.header) {
        // ring the nearest sample of each channel
        const hd = A.header, i = Math.round(xToT(hoverX) * hd.sampleRate), chH = lane.h / hd.channels;
        g.strokeStyle = COL.ink;
        g.lineWidth = 1.5;
        for (let c = 0; c < hd.channels; c++) {
          const v = rawAt(i, c);
          if (v == null) { continue; }
          const mid = lane.y + c * chH + chH / 2, half = chH / 2 - 3;
          g.beginPath();
          g.arc(tToX(i / hd.sampleRate), mid - ampMap(v) * half, 5, 0, Math.PI * 2);
          g.stroke();
        }
      }
    }
    const x = tToX(scrubT ?? video.currentTime);
    if (x >= GUTTER && x <= w) {
      g.fillStyle = COL.ink;
      g.fillRect(Math.round(x), 0, 1, h);
      g.beginPath();
      g.moveTo(x - 5, 0); g.lineTo(x + 6, 0); g.lineTo(x + 0.5, 7); g.closePath();
      g.fill();
    }
  }

  // ------------------------------------------------------------------ overview strip
  let overviewImg = document.createElement('canvas');
  function drawOverviewImage(w, h) {
    const dpr = window.devicePixelRatio || 1;
    overviewImg.width = Math.max(1, Math.round(w * dpr));
    overviewImg.height = Math.max(1, Math.round(h * dpr));
    const g = overviewImg.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const hd = A.header, d = duration();
    if (!hd || !A.buckets || !d) { return; }
    const ch = hd.channels, stride = ch * 3, mid = h / 2;
    g.fillStyle = COL.peak;
    for (let x = 0; x < w; x++) {
      const b0 = Math.floor((x / w) * d * hd.bucketsPerSec), b1 = Math.min(A.buckets, Math.max(b0 + 1, Math.floor(((x + 1) / w) * d * hd.bucketsPerSec)));
      let m = 0;
      for (let b = b0; b < b1; b++) {
        for (let c = 0; c < ch; c++) {
          const o = b * stride + c * 3;
          m = Math.max(m, A.peaks[o + 1], -A.peaks[o]);
        }
      }
      const a = (m / 32767) * (mid - 2);
      g.fillRect(x, mid - a, 1, Math.max(1, a * 2));
    }
  }
  function drawOverview() {
    const { g, w, h } = fitCanvas(overviewC);
    if (dirtyOverview) { drawOverviewImage(w, h); dirtyOverview = false; }
    g.clearRect(0, 0, w, h);
    g.drawImage(overviewImg, 0, 0, w, h);
    const d = duration();
    if (!d) { return; }
    const x0 = (view.t0 / d) * w, x1 = (view.t1 / d) * w;
    g.fillStyle = COL.dim;
    g.fillRect(0, 0, x0, h);
    g.fillRect(x1, 0, w - x1, h);
    g.strokeStyle = COL.hover;
    g.lineWidth = 1;
    g.strokeRect(Math.round(x0) + 0.5, 0.5, Math.max(2, x1 - x0 - 1), h - 1);
    if (sel) {
      g.fillStyle = COL.selEdge;
      g.fillRect((sel.a / d) * w, h - 3, Math.max(1, ((sel.b - sel.a) / d) * w), 3);
    }
    g.fillStyle = COL.ink;
    g.fillRect(Math.round((video.currentTime / d) * w), 0, 1, h);
  }

  // ------------------------------------------------------------------ meters / spectrum / scope
  const meterState = { disp: [], hold: [], holdAt: [], clip: [] };
  let lastFrame = performance.now();
  const M_MIN = -60;
  const mY = (db, top, hgt) => top + hgt - (clamp((db - M_MIN) / -M_MIN, 0, 1)) * hgt;

  function drawMeters(levels, dt) {
    const { g, w, h } = fitCanvas($('meters'));
    g.clearRect(0, 0, w, h);
    const names = channelNamesNow();
    const inputs = levels ? levels.inputs : names.map(() => ({ peak: 0, rms: 0 }));
    const outputs = levels ? levels.outputs : [{ peak: 0, rms: 0 }, { peak: 0, rms: 0 }];
    const bars = [...inputs.map((l, i) => ({ l, name: names[i] || `${i + 1}` })), null,
      { l: outputs[0], name: 'L out' }, { l: outputs[1], name: 'R out' }];
    const scaleW = 26, top = 16, bottom = 16, hgt = h - top - bottom;
    const n = bars.length;
    const gap = 4, bw = Math.max(6, Math.min(22, (w - scaleW - gap * n) / n));
    g.font = MONO;
    g.textBaseline = 'middle';
    let lastLabel = -Infinity;
    for (const db of [0, -3, -6, -12, -18, -24, -36, -48, -60]) {
      const y = Math.round(mY(db, top, hgt)) + 0.5;
      g.fillStyle = COL.tert;
      g.textAlign = 'right';
      if (y - lastLabel >= 12) { g.fillText(String(db), scaleW - 6, y); lastLabel = y; }
      g.fillStyle = COL.gridSoft;
      g.fillRect(scaleW, y, w - scaleW, 1);
    }
    g.textAlign = 'center';
    let x = scaleW;
    bars.forEach((bar, i) => {
      if (!bar) { x += gap * 2; return; }
      const pk = dbOf(bar.l.peak), rm = dbOf(bar.l.rms);
      const prev = meterState.disp[i] ?? -100;
      const disp = Math.max(pk, prev - 24 * dt); // 24 dB/s fall
      meterState.disp[i] = disp;
      const now = performance.now();
      if (!(pk < (meterState.hold[i] ?? -200)) || now - (meterState.holdAt[i] || 0) > 1500) { meterState.hold[i] = pk; meterState.holdAt[i] = now; }
      if (bar.l.peak >= 0.999) { meterState.clip[i] = true; }
      g.fillStyle = COL.s2;
      g.fillRect(x, top, bw, hgt);
      const grad = g.createLinearGradient(0, top + hgt, 0, top);
      const zone = (db) => (db - M_MIN) / -M_MIN;
      grad.addColorStop(0, COL.good);
      grad.addColorStop(zone(-18), COL.good);
      grad.addColorStop(zone(-18) + 0.001, COL.warn);
      grad.addColorStop(zone(-6), COL.warn);
      grad.addColorStop(zone(-6) + 0.001, COL.danger);
      grad.addColorStop(1, COL.danger);
      g.fillStyle = grad;
      g.globalAlpha = 0.45;
      const yp = mY(disp, top, hgt);
      g.fillRect(x, yp, bw, top + hgt - yp);
      g.globalAlpha = 1;
      const yr = mY(rm, top, hgt);
      g.fillRect(x + 2, yr, bw - 4, top + hgt - yr);
      const hold = meterState.hold[i];
      if (hold > M_MIN) {
        g.fillStyle = hold > -1 ? COL.danger : COL.ink;
        g.fillRect(x, Math.round(mY(hold, top, hgt)), bw, 2);
      }
      g.fillStyle = meterState.clip[i] ? COL.danger : COL.s3;
      g.fillRect(x, 2, bw, 8);
      g.fillStyle = COL.subtle;
      g.fillText(bar.name.replace(' out', ''), x + bw / 2, h - 7);
      x += bw + gap;
    });
    g.textAlign = 'left';
    return levels;
  }

  function drawCorr(levels) {
    const { g, w, h } = fitCanvas($('corr'));
    g.clearRect(0, 0, w, h);
    g.fillStyle = COL.s2;
    g.fillRect(0, h / 2 - 3, w, 6);
    g.fillStyle = COL.hair2;
    g.fillRect(Math.round(w / 2), 0, 1, h);
    g.font = MONO;
    g.fillStyle = COL.tert;
    g.textBaseline = 'top';
    g.fillText('−1', 0, h - 10);
    g.textAlign = 'right';
    g.fillText('+1', w, h - 10);
    g.textAlign = 'left';
    const c = levels && levels.correlation;
    if (c == null) { return; }
    meterState.corr = meterState.corr == null ? c : meterState.corr * 0.85 + c * 0.15;
    const v = meterState.corr;
    const x = ((v + 1) / 2) * w;
    g.fillStyle = v < 0 ? COL.danger : COL.good;
    g.fillRect(Math.min(x, w / 2), h / 2 - 3, Math.abs(x - w / 2), 6);
    g.fillStyle = COL.ink;
    g.fillRect(Math.round(x) - 1, h / 2 - 7, 3, 14);
  }
  $('corr').style.height = '24px';

  let specHold = null, specCursorX = -1;
  function drawSpectrum() {
    const { g, w, h } = fitCanvas($('spectrum'));
    g.clearRect(0, 0, w, h);
    const ctx = graph.ctx;
    const sr = ctx ? ctx.sampleRate : 48000, nyq = sr / 2;
    const fMin = 20, fMax = Math.min(nyq, 24000);
    const xOf = (f) => (Math.log10(f / fMin) / Math.log10(fMax / fMin)) * w;
    const DMIN = -110, DMAX = -10;
    const yOf = (d) => h - ((clamp(d, DMIN, DMAX) - DMIN) / (DMAX - DMIN)) * h;
    g.font = MONO;
    g.textBaseline = 'top';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
      if (f > fMax) { continue; }
      const x = Math.round(xOf(f)) + 0.5;
      g.fillStyle = COL.grid;
      g.fillRect(x, 0, 1, h);
      g.fillStyle = COL.tert;
      g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x + 2, h - 12);
    }
    for (const d of [-20, -40, -60, -80, -100]) {
      const y = Math.round(yOf(d)) + 0.5;
      g.fillStyle = COL.gridSoft;
      g.fillRect(0, y, w, 1);
      g.fillStyle = COL.tert;
      g.fillText(String(d), 2, y + 2);
    }
    const data = graph.spectrumDb();
    if (!data) { return; }
    const binHz = nyq / data.length;
    if (!specHold || specHold.length !== data.length) { specHold = new Float32Array(data.length).fill(-200); }
    // One point per pixel column (max of the bins it covers).
    const pts = [];
    let domF = 0, domV = -Infinity;
    for (let x = 0; x < w; x++) {
      const f0 = fMin * Math.pow(fMax / fMin, x / w), f1 = fMin * Math.pow(fMax / fMin, (x + 1) / w);
      const b0 = Math.max(1, Math.floor(f0 / binHz)), b1 = Math.max(b0 + 1, Math.ceil(f1 / binHz));
      let v = -200;
      for (let b = b0; b < b1 && b < data.length; b++) {
        if (data[b] > v) { v = data[b]; }
        if (data[b] > domV) { domV = data[b]; domF = b * binHz; }
      }
      pts.push(v);
    }
    if (ui.hold) {
      for (let i = 0; i < data.length; i++) { specHold[i] = Math.max(data[i], specHold[i] - 0.4); }
      g.strokeStyle = COL.hoverLine;
      g.lineWidth = 1;
      g.beginPath();
      for (let x = 0; x < w; x++) {
        const f0 = fMin * Math.pow(fMax / fMin, x / w), f1 = fMin * Math.pow(fMax / fMin, (x + 1) / w);
        const b0 = Math.max(1, Math.floor(f0 / binHz)), b1 = Math.max(b0 + 1, Math.ceil(f1 / binHz));
        let v = -200;
        for (let b = b0; b < b1 && b < data.length; b++) { if (specHold[b] > v) { v = specHold[b]; } }
        if (x === 0) { g.moveTo(x, yOf(v)); } else { g.lineTo(x, yOf(v)); }
      }
      g.stroke();
    }
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, COL.spec);
    grad.addColorStop(1, 'transparent');
    g.globalAlpha = 0.45;
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(0, h);
    pts.forEach((v, x) => g.lineTo(x, yOf(v)));
    g.lineTo(w, h);
    g.closePath();
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = COL.spec;
    g.lineWidth = 1.5;
    g.beginPath();
    pts.forEach((v, x) => (x === 0 ? g.moveTo(x, yOf(v)) : g.lineTo(x, yOf(v))));
    g.stroke();
    $('dominant').textContent = domV > -100 ? `${fmtHz(domF)} · ${fmtDb(domV)} dB` : '—';
    if (specCursorX >= 0) {
      const f = fMin * Math.pow(fMax / fMin, specCursorX / w);
      const v = data[Math.round(f / binHz)] ?? -200;
      $('spec-cursor').textContent = `${fmtHz(f)} · ${fmtDb(v)} dB`;
      g.fillStyle = COL.hoverLine;
      g.fillRect(Math.round(specCursorX), 0, 1, h);
    }
  }
  $('spectrum').addEventListener('pointermove', (e) => { specCursorX = e.offsetX; });
  $('spectrum').addEventListener('pointerleave', () => { specCursorX = -1; $('spec-cursor').textContent = '—'; });

  function drawScope(levels) {
    const c = $('scope');
    const { g, w, h } = fitCanvas(c);
    g.clearRect(0, 0, w, h);
    g.strokeStyle = COL.grid;
    g.beginPath();
    g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.moveTo(0, h / 2); g.lineTo(w, h / 2);
    g.stroke();
    if (!levels) { return; }
    const L = levels.scopeL, R = levels.scopeR, k = (w / 2) * 0.7;
    g.fillStyle = COL.peak;
    for (let i = 0; i < L.length; i += 2) {
      const x = w / 2 + (R[i] - L[i]) * k * Math.SQRT1_2, y = h / 2 - (L[i] + R[i]) * k * Math.SQRT1_2;
      g.fillRect(x, y, 1.2, 1.2);
    }
  }
  $('meters').addEventListener('click', () => { meterState.clip = []; meterState.hold = []; });

  // ------------------------------------------------------------------ side panel content
  function channelNamesNow() {
    const n = graph.channels;
    if (A.header && A.header.channels === n) { return A.header.names || AN.channelNames(A.header.layout, n); }
    return AN.channelNames(graph.layout, n);
  }

  function renderLoudStats() {
    const s = A.stats;
    const cell = (label, value, unit) => `<div class="stat" title="${label}: ${value} ${unit}"><span>${label}</span><b>${value}<small> ${unit}</small></b></div>`;
    if (!s) {
      $('loudstats').innerHTML = `<div class="hint wide">${A.state === 'running' ? 'Measuring…' : '—'}</div>`;
      return;
    }
    const clipped = s.channels.reduce((n, c) => n + c.clipped, 0);
    $('loudstats').innerHTML =
      cell('Integrated', s.integrated == null ? '—' : fmtDb(s.integrated), 'LUFS') +
      cell('Range (LRA)', s.lra == null ? '—' : s.lra.toFixed(1), 'LU') +
      cell('Max momentary', s.maxMomentary == null ? '—' : fmtDb(s.maxMomentary), 'LUFS') +
      cell('Max short-term', s.maxShortTerm == null ? '—' : fmtDb(s.maxShortTerm), 'LUFS') +
      cell('Sample peak', fmtDb(s.peakDb), 'dBFS') +
      cell('Clipped', clipped.toLocaleString(), clipped === 1 ? 'sample' : 'samples');
  }

  function kv(rows) {
    return `<dl class="kv">${rows.filter((r) => r[1] !== undefined && r[1] !== '' && r[1] !== null)
      .map(([k, v]) => `<dt>${esc(k)}</dt><dd title="${esc(v)}">${esc(v)}</dd>`).join('')}</dl>`;
  }

  function renderInfo() {
    const mi = mediaInfo;
    const parts = [];
    const name = fileName();
    const d = duration();
    parts.push('<div class="eyebrow">File</div>', kv([
      ['Name', name],
      ['Container', mi ? (mi.containerLong || mi.container) : undefined],
      ['Size', mi && mi.size ? fmtBytes(mi.size) : undefined],
      ['Duration', d ? fmtTime(d, 3) : undefined],
      ['Overall bitrate', mi && mi.bitRate ? fmtRate(mi.bitRate) : undefined],
      ...(mi ? Object.entries(mi.tags || {}).filter(([k]) => ['title', 'encoder', 'creation_time', 'artist', 'comment'].includes(k)).map(([k, v]) => [k[0].toUpperCase() + k.slice(1).replace('_', ' '), v]) : []),
    ]));
    const v = mi && mi.video;
    parts.push('<div class="eyebrow">Video</div>', kv([
      ['Codec', v ? `${v.codec}${v.profile ? ` · ${v.profile}` : ''}` : undefined],
      ['Resolution', video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}` : undefined],
      ['Frame rate', v && v.fps ? `${v.fps.toFixed(3).replace(/\.?0+$/, '')} fps` : undefined],
      ['Pixel format', v ? v.pixFmt : undefined],
      ['Bit depth', v && v.bitDepth ? `${v.bitDepth}-bit` : undefined],
      ['Color', v ? v.colorSpace : undefined],
      ['Bitrate', v && v.bitRate ? fmtRate(v.bitRate) : undefined],
    ]));
    const a = mi && mi.audio;
    const ch = a ? a.channels : A.header ? A.header.channels : 0;
    parts.push('<div class="eyebrow">Audio</div>', kv([
      ['Codec', a ? `${a.codecLong || a.codec}${a.profile ? ` · ${a.profile}` : ''}` : undefined],
      ['Sample rate', a ? `${a.sampleRate} Hz` : undefined],
      ['Channels', ch ? `${ch} · ${a && a.layout ? a.layout : layoutName(ch)}` : undefined],
      ['Order', ch ? channelNamesNow().join(' ') : undefined],
      ['Sample format', a ? a.sampleFmt : undefined],
      ['Bit depth', a && a.bitsPerSample ? `${a.bitsPerSample}-bit` : undefined],
      ['Bitrate', a && a.bitRate ? fmtRate(a.bitRate) : undefined],
      ['Language', a && a.language && a.language !== 'und' ? a.language : undefined],
      ['Tracks', mi && mi.audioTracks > 1 ? `${mi.audioTracks} (playing the first)` : undefined],
    ]));
    const p = core.path;
    const pathLabel = { native: 'Native (VS Code decoder)', 'ffmpeg-stream': 'ffmpeg · live stream', 'ffmpeg-file': 'ffmpeg · cached file' }[p.kind];
    const ctx = graph.ctx;
    parts.push('<div class="eyebrow">Playback</div>', kv([
      ['Path', pathLabel],
      ['Conversion', p.detail || (p.kind === 'native' ? 'none' : undefined)],
      ['Output', ctx ? `${graph.outputChannels === 2 && graph.channels > 2 ? 'Stereo downmix' : layoutName(graph.outputChannels)} · ${ctx.sampleRate} Hz` : 'starts on first play'],
      ['Latency', ctx ? `${Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000)} ms` : undefined],
      ['Remote host', remote || undefined],
    ]));
    if (A.stats) {
      parts.push('<div class="eyebrow">Channels</div><table class="ch"><tr><th>Ch</th><th>Peak</th><th>RMS</th><th>DC</th><th>Clip</th></tr>' +
        A.stats.channels.map((c) => `<tr><td>${esc(c.name)}</td><td>${fmtDb(c.peakDb)}</td><td>${fmtDb(c.rmsDb)}</td><td>${(c.dc * 100).toFixed(3)}%</td><td class="${c.clipped ? 'clip' : ''}">${c.clipped}</td></tr>`).join('') +
        '</table>');
    }
    $('info').innerHTML = parts.join('');
  }

  function buildStrips() {
    const names = channelNamesNow();
    const rows = names.map((n, i) => {
      const s = graph.strips[i];
      return `<div class="strip" data-i="${i}">
        <span class="name">${esc(n)}</span>
        <span class="mini"><button class="m ${s.mute ? 'on' : ''}" title="Mute">M</button><button class="s ${s.solo ? 'on' : ''}" title="Solo">S</button><button class="p ${s.invert ? 'on' : ''}" title="Invert polarity">Ø</button></span>
        <input type="range" min="-24" max="12" step="0.5" value="${s.trimDb}" title="Trim (double-click: 0 dB)">
        <span class="readout">${fmtDb(s.trimDb)} dB</span>
      </div>`;
    });
    $('strips').innerHTML = rows.join('');
    $('b-mono').classList.toggle('on', graph.mono);
    $('b-swap').classList.toggle('on', graph.swap);
    $('b-swap').disabled = graph.channels < 2;
    const outs = graph.outputChannels;
    $('out-hint').textContent = graph.ctx
      ? `Output: ${outs === 2 && graph.channels > 2 ? `${layoutName(graph.channels)} → stereo downmix (ITU, LFE dropped)` : layoutName(outs)}${graph.ctx.destination.maxChannelCount > 2 ? ` · device has ${graph.ctx.destination.maxChannelCount} ch` : ''}`
      : 'Output routing starts on the first play.';
  }
  $('strips').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    const row = e.target.closest('.strip');
    if (!btn || !row) { return; }
    graph.ensure();
    const i = Number(row.dataset.i), s = graph.strips[i];
    if (btn.classList.contains('m')) { graph.setStrip(i, { mute: !s.mute }); }
    if (btn.classList.contains('s')) { graph.setStrip(i, { solo: !s.solo }); }
    if (btn.classList.contains('p')) { graph.setStrip(i, { invert: !s.invert }); }
    buildStrips();
  });
  $('strips').addEventListener('input', (e) => {
    const row = e.target.closest('.strip');
    if (!row) { return; }
    const i = Number(row.dataset.i);
    graph.setStrip(i, { trimDb: Number(e.target.value) });
    row.querySelector('.readout').textContent = `${fmtDb(Number(e.target.value))} dB`;
  });
  $('strips').addEventListener('dblclick', (e) => {
    if (e.target.type !== 'range') { return; }
    const row = e.target.closest('.strip');
    graph.setStrip(Number(row.dataset.i), { trimDb: 0 });
    buildStrips();
  });
  $('b-mono').onclick = () => { graph.ensure(); graph.setMono(!graph.mono); buildStrips(); renderInfo(); };
  $('b-swap').onclick = () => { graph.ensure(); graph.setSwap(!graph.swap); buildStrips(); };
  $('b-reset').onclick = () => { graph.resetStrips(); buildStrips(); renderInfo(); };

  /** Channels the graph should expect: the stream actually played (an MP3 conversion is stereo). */
  function configureChannels() {
    const p = core.path;
    let n = 0, layout = 0;
    if (A.header) { n = A.header.channels; layout = A.header.layout; }
    else if (mediaInfo && mediaInfo.audio) { n = Math.min(8, mediaInfo.audio.channels); layout = mediaInfo.audio.channels <= 8 ? mediaInfo.audio.layoutMask : 0; }
    if (/MP3/.test(p.detail || '')) { n = Math.min(n, 2); layout = n === 1 ? 0x4 : 0x3; }
    if (n) { graph.setChannels(n, layout); }
    buildStrips();
  }

  // ------------------------------------------------------------------ header badges
  function fileName() {
    try { return decodeURIComponent((core.src || '').split('?')[0].split('/').pop() || ''); } catch { return ''; }
  }
  function updateBadges() {
    $('title').textContent = fileName();
    const a = mediaInfo && mediaInfo.audio;
    const b = [];
    const codec = a ? a.codec : '';
    const sr = a ? a.sampleRate : 0;
    const ch = a ? a.channels : 0;
    if (codec) { b.push(`<span class="badge">${esc(codec.toUpperCase())}</span>`); }
    if (sr) { b.push(`<span class="badge">${(sr / 1000).toFixed(sr % 1000 ? 1 : 0)} kHz</span>`); }
    if (ch) { b.push(`<span class="badge">${esc(a && a.layout ? a.layout : layoutName(ch))}</span>`); }
    const p = core.path;
    const label = { native: '', 'ffmpeg-stream': 'ffmpeg · streaming', 'ffmpeg-file': 'ffmpeg · lossless' }[p.kind];
    if (p.kind === 'ffmpeg-file' && /MP3/.test(p.detail)) { b.push('<span class="badge accent">ffmpeg · MP3</span>'); }
    else if (label) { b.push(`<span class="badge ${p.kind === 'none' ? 'warn' : 'accent'}">${esc(label)}</span>`); }
    if (remote) { b.push(`<span class="badge">${esc(remote)}</span>`); }
    $('badges').innerHTML = b.join(' ');
  }

  // ------------------------------------------------------------------ transport
  const fps = () => (mediaInfo && mediaInfo.video && mediaInfo.video.fps) || 30;
  const isPlaying = () => (!video.paused && !video.ended) || core.holding;

  function flashBig(playing) {
    const el = $('bigplay');
    el.innerHTML = icon(playing ? 'play' : 'pause');
    el.classList.add('show');
    clearTimeout(flashBig.t);
    flashBig.t = setTimeout(() => el.classList.remove('show'), 450);
  }

  function togglePlay() {
    graph.ensure();
    if (isPlaying()) { video.pause(); flashBig(false); }
    else {
      if (video.ended) { video.currentTime = sel ? sel.a : 0; }
      void video.play().catch(() => {});
      flashBig(true);
    }
  }
  function seek(t) {
    const d = duration();
    video.currentTime = clamp(t, 0, d ? d - 0.001 : t);
  }
  function step(frames) {
    video.pause();
    seek(video.currentTime + frames / fps());
  }

  $('b-play').onclick = togglePlay;
  $('b-start').onclick = () => seek(sel && video.currentTime > sel.a + 0.05 ? sel.a : 0);
  $('b-end').onclick = () => seek(duration());
  $('b-back').onclick = () => seek(video.currentTime - 5);
  $('b-fwd').onclick = () => seek(video.currentTime + 5);
  $('b-fprev').onclick = () => step(-1);
  $('b-fnext').onclick = () => step(1);
  video.addEventListener('click', togglePlay);
  video.addEventListener('dblclick', () => toggleFullscreen());

  $('b-loop').onclick = () => { ui.loop = !ui.loop; save(); syncControls(); };
  $('rate').onchange = () => { video.playbackRate = Number($('rate').value); };
  video.addEventListener('ratechange', () => { $('rate').value = String(video.playbackRate); syncPitch(); });
  $('b-pitch').onclick = () => { ui.pitch = !ui.pitch; save(); applyPitch(); syncPitch(); };
  function applyPitch() {
    for (const el of [video, core.audio]) { el.preservesPitch = ui.pitch; }
  }
  // Only shown off 1×: "Natural pitch" keeps voices sounding normal when sped up / slowed down;
  // "Tape pitch" lets the pitch follow the speed (higher when faster, lower when slower).
  function syncPitch() {
    const b = $('b-pitch');
    b.style.display = video.playbackRate === 1 ? 'none' : '';
    b.textContent = ui.pitch ? 'Natural pitch' : 'Tape pitch';
    b.classList.toggle('on', !ui.pitch);
    b.title = ui.pitch
      ? 'Voices keep their normal pitch at this speed. Click for tape-style pitch (higher when faster, lower when slower).'
      : 'Pitch follows the speed like a tape (higher when faster, lower when slower). Click to keep the normal pitch.';
  }

  const vol = $('volume');
  vol.oninput = () => { ui.volumeDb = Number(vol.value); ui.muted = false; applyVolume(); };
  vol.ondblclick = () => { ui.volumeDb = 0; applyVolume(); };
  $('b-mute').onclick = () => { ui.muted = !ui.muted; applyVolume(); };
  function applyVolume() {
    graph.setMaster(ui.volumeDb);
    graph.setMuted(ui.muted);
    vol.value = String(ui.volumeDb);
    $('vol-readout').textContent = ui.muted ? 'muted' : ui.volumeDb <= -60 ? '−∞ dB' : `${ui.volumeDb > 0 ? '+' : ''}${fmtDb(ui.volumeDb)} dB`;
    $('b-mute').innerHTML = icon(ui.muted || ui.volumeDb <= -60 ? 'mute' : 'vol');
    $('b-mute').classList.toggle('on', ui.muted);
    vol.title = graph.active || !graph.ctx ? 'Volume, up to +12 dB (↑ / ↓). Double-click: 0 dB' : 'Volume';
    save();
  }

  $('b-panel').onclick = () => { ui.panelOpen = !ui.panelOpen; save(); applyPanel(); };
  function applyPanel() {
    if (!ui.panelPx) { ui.panelPx = Math.round(clamp(window.innerHeight * 0.46, 260, 520)); }
    panel.classList.toggle('closed', !ui.panelOpen);
    $('splitter').style.display = ui.panelOpen ? '' : 'none';
    fitPanel();
    $('b-panel').classList.toggle('on', ui.panelOpen);
    applySide();
    applyLaneTools();
    dirtyStatic = dirtyOverview = true;
  }
  // Keep the saved split size as a preference. At very short heights the editor scrolls
  // instead of squeezing either the playback controls or the audio canvas to zero.
  const MIN_PANEL_HEIGHT = 148;
  function panelRoom() {
    const height = app.clientHeight;
    return Math.max(MIN_PANEL_HEIGHT, height - $('transport').offsetHeight - $('splitter').offsetHeight - Math.max(60, height * 0.25));
  }
  function fitPanel() {
    const height = Math.round(clamp(ui.panelPx, MIN_PANEL_HEIGHT, panelRoom()));
    panel.style.height = height + 'px';
    panel.style.setProperty('--panel-height', height + 'px');
    panel.classList.toggle('short-panel', height < 192);
  }
  const toolsButton = $('b-lane-tools');
  let laneToolsOpen = false;
  function applyLaneTools() {
    const compact = timeline.clientWidth > 0 && (timeline.clientWidth < 620 || app.clientHeight < 520);
    timeline.classList.toggle('compact-tools', compact);
    timeline.classList.toggle('tools-open', laneToolsOpen);
    toolsButton.setAttribute('aria-expanded', String(laneToolsOpen));
  }
  toolsButton.onclick = () => { laneToolsOpen = !laneToolsOpen; applyLaneTools(); };
  let layoutFrame = 0;
  const responsiveObserver = new ResizeObserver(() => {
    if (layoutFrame) { return; }
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      fitPanel();
      applyLaneTools();
    });
  });
  for (const el of [app, $('transport'), timeline]) { responsiveObserver.observe(el); }
  // Narrow editors start with more room for the timeline, but can open a temporary drawer.
  // Opening or closing it does not overwrite the user's wide-layout preference.
  const narrowLayout = window.matchMedia('(width < 720px)');
  let narrowSideOpen = false;
  const openSideButton = $('b-side-open'), closeSideButton = $('b-side-close');
  function applySide() {
    const narrow = narrowLayout.matches;
    const open = narrow ? narrowSideOpen : ui.sideOpen;
    panel.classList.toggle('side-drawer', narrow);
    panel.classList.toggle('side-closed', !open);
    $('side-rail-label').textContent = { levels: 'Levels', spectrum: 'Spectrum', info: 'Info', mixer: 'Mixer' }[ui.tab] || '';
    openSideButton.setAttribute('aria-expanded', String(open));
    dirtyStatic = dirtyOverview = true;
  }
  function setSideOpen(open) {
    if (narrowLayout.matches) { narrowSideOpen = open; }
    else { ui.sideOpen = open; save(); }
    applySide();
    (open ? closeSideButton : openSideButton).focus();
  }
  narrowLayout.addEventListener('change', () => { narrowSideOpen = false; applySide(); });
  closeSideButton.onclick = () => setSideOpen(false);
  openSideButton.onclick = () => setSideOpen(true);
  $('side-rail-label').onclick = () => openSideButton.click();
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { fitPanel(); applySide(); applyLaneTools(); hideMenu(); themePop.classList.remove('show'); }, 50);
  });

  // Webviews can't go fullscreen (the iframe lacks allow="fullscreen"), so this
  // maximizes the editor group in VS Code instead — distinct from hiding the panel.
  function toggleFullscreen() {
    core.vscode.postMessage({ type: 'maximize' });
  }
  $('b-full').onclick = toggleFullscreen;

  $('b-snap').onclick = async () => {
    try {
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      core.showStatus(`Copied frame at ${fmtTime(video.currentTime)} (${c.width}×${c.height})`);
    } catch (e) {
      core.showStatus(`Could not copy the frame: ${e.message || e}`, 'warn');
    }
  };
  // ------------------------------------------------------------------ typed times
  /**
   * Parses "83.5", "83.5s", "1:23.5", "01:23:45.250" (comma decimals too). Returns seconds or null.
   * @param {string} text
   */
  function parseTime(text) {
    const t = String(text).trim().replace(',', '.').replace(/\s*(s|sec|secs|seconds)$/i, '');
    if (!t) { return null; }
    const parts = t.split(':');
    if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d*)?$|^\.\d+$/.test(p))) { return null; }
    let v = 0;
    for (const p of parts) { v = v * 60 + Number(p); }
    return Number.isFinite(v) ? v : null;
  }
  const fmtFull = (t) => fmtTime(t, 3, duration() >= 3600);
  function flagBad(el) {
    el.classList.remove('bad');
    void el.offsetWidth; // restart the animation
    el.classList.add('bad');
  }
  const tGo = $('t-go');
  $('t-cur').onclick = () => {
    $('time').classList.add('editing');
    tGo.value = fmtFull(video.currentTime);
    tGo.focus();
    tGo.select();
  };
  tGo.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      const v = parseTime(tGo.value);
      if (v == null || v > duration() + 1e-6) { flagBad(tGo); return; }
      seek(v);
      closeGo();
    } else if (e.key === 'Escape') { closeGo(); }
  });
  function closeGo() { $('time').classList.remove('editing'); tGo.classList.remove('bad'); tGo.blur(); }
  tGo.addEventListener('blur', closeGo);

  // selection start / end
  function applySelInput(which) {
    const el = $(which === 'a' ? 'sel-in' : 'sel-out');
    const d = duration();
    if (!el.value.trim()) { return true; }
    const v = parseTime(el.value);
    if (v == null || v > d + 1e-6) { flagBad(el); return false; }
    let a = sel ? sel.a : 0, b = sel ? sel.b : d;
    if (which === 'a') { a = v; } else { b = v; }
    if (!(b > a)) { flagBad(el); return false; }
    sel = { a, b };
    el.classList.remove('bad');
    updateSelInfo();
    // show the selection if it is out of view
    if (sel.b < view.t0 || sel.a > view.t1) { setView(sel.a - (sel.b - sel.a) * 0.05, sel.b + (sel.b - sel.a) * 0.05); }
    return true;
  }
  for (const [id, which] of [['sel-in', 'a'], ['sel-out', 'b']]) {
    const el = $(id);
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        if (applySelInput(which)) {
          if (which === 'a' && !$('sel-out').value.trim()) { $('sel-out').focus(); } else { el.blur(); }
        }
      } else if (e.key === 'Escape') { el.blur(); updateSelInfo(true); }
    });
    el.addEventListener('change', () => applySelInput(which));
    el.addEventListener('blur', () => setTimeout(() => updateSelInfo(true), 0));
  }
  $('b-help').onclick = () => $('help').classList.toggle('show');
  $('help').onclick = (e) => { if (e.target.id === 'help') { $('help').classList.remove('show'); } };

  // splitter
  $('splitter').addEventListener('pointerdown', (e) => {
    const sp = $('splitter');
    sp.setPointerCapture(e.pointerId);
    sp.classList.add('drag');
    const startY = e.clientY, startHeight = panel.offsetHeight;
    const move = (ev) => {
      ui.panelPx = Math.round(clamp(startHeight + startY - ev.clientY, MIN_PANEL_HEIGHT, panelRoom()));
      fitPanel();
      dirtyStatic = dirtyOverview = true;
    };
    const up = () => { sp.classList.remove('drag'); sp.removeEventListener('pointermove', move); save(); };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('lostpointercapture', up, { once: true });
  });

  // idle chrome
  let idleTimer = 0;
  stage.addEventListener('pointermove', () => {
    stage.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (isPlaying()) { stage.classList.add('idle'); } }, 2500);
  });

  // lane bar controls
  $('lane-toggle').onclick = (e) => {
    const btn = e.target.closest('button[data-lane]');
    if (!btn) { return; }
    const k = btn.dataset.lane;
    ui.lanes[k] = !ui.lanes[k];
    if (!ui.lanes.wave && !ui.lanes.spec && !ui.lanes.loud) { ui.lanes[k] = true; }
    save(); syncControls(); dirtyStatic = true;
  };
  $('wave-scale').onclick = (e) => {
    const btn = e.target.closest('button[data-v]');
    if (!btn) { return; }
    const v = btn.dataset.v;
    ui.waveScale = v; save(); syncControls(); dirtyStatic = true;
  };
  $('cmap').onchange = () => { ui.colormap = $('cmap').value; save(); buildLut(); repaintMel(); };
  function setSpecMode(m) { ui.specMode = m; ui.specLo = 0; ui.specHi = 1; save(); syncControls(); dirtyStatic = true; }
  $('spec-mode').onclick = (e) => { const b = e.target.closest('button'); if (b) { setSpecMode(b.dataset.v); } };
  let lutTimer = 0;
  const onRange = () => {
    ui.dbFloor = Number($('db-floor').value);
    ui.dbCeil = Math.max(ui.dbFloor + 10, Number($('db-ceil').value));
    buildLut();
    clearTimeout(lutTimer);
    lutTimer = setTimeout(() => { repaintMel(); save(); }, 60);
  };
  $('db-floor').oninput = onRange;
  $('db-ceil').oninput = onRange;
  $('b-zin').onclick = () => zoom(0.5);
  $('b-zout').onclick = () => zoom(2);
  $('b-fit').onclick = () => { fit(); resetVZoom(); };
  $('b-vin').onclick = () => vZoom(0.5);
  $('b-vout').onclick = () => vZoom(2);
  $('vzoomread').onclick = () => resetVZoom();
  $('zoomread').onclick = () => fit();
  /** Toggle repeat of the selection; turning it on jumps to the start and plays. */
  function loopSelection() {
    if (!sel) { return; }
    graph.ensure();
    if (ui.loop && isPlaying()) { ui.loop = false; }
    else {
      ui.loop = true;
      seek(sel.a);
      void video.play().catch(() => {});
    }
    save();
    syncControls();
  }
  $('b-zsel').onclick = () => { if (sel) { setView(sel.a - (sel.b - sel.a) * 0.05, sel.b + (sel.b - sel.a) * 0.05); } };
  $('b-follow').onclick = () => { ui.follow = !ui.follow; save(); syncControls(); };
  function exportSel(format) {
    if (!sel) { return; }
    vscode.postMessage({ type: 'export', start: sel.a, end: sel.b, format });
  }

  $('tabs').onclick = (e) => {
    const tb = e.target.closest('button[data-tab]');
    if (!tb) { return; }
    const t = tb.dataset.tab;
    ui.tab = t; save(); syncControls(); applySide();
    if (t === 'info') { renderInfo(); }
  };
  $('fft').onchange = () => { ui.fft = Number($('fft').value); graph.setFftSize(ui.fft); specHold = null; save(); };
  $('b-hold').onclick = () => { ui.hold = !ui.hold; specHold = null; save(); syncControls(); };

  function syncControls() {
    document.querySelectorAll('#lane-toggle button').forEach((b) => b.classList.toggle('on', !!ui.lanes[b.dataset.lane]));
    document.querySelectorAll('#wave-scale button').forEach((b) => b.classList.toggle('on', b.dataset.v === ui.waveScale));
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === `tab-${ui.tab}`));
    $('cmap').value = ui.colormap;
    $('db-floor').value = String(ui.dbFloor);
    $('db-ceil').value = String(ui.dbCeil);
    $('b-loop').classList.toggle('on', ui.loop);
    document.querySelectorAll('#spec-mode button').forEach((b) => b.classList.toggle('on', b.dataset.v === ui.specMode));
    updateZoomRead();
    syncPitch();
    $('b-follow').classList.toggle('on', ui.follow);
    $('b-hold').classList.toggle('on', ui.hold);
    $('fft').value = String(ui.fft);
    $('rate').value = String(video.playbackRate);
    updateSelInfo();
  }

  function updateSelInfo(force) {
    const has = !!sel;
    for (const [id, v] of [['sel-in', has ? sel.a : null], ['sel-out', has ? sel.b : null]]) {
      const el = $(id);
      if (force || document.activeElement !== el) { el.value = v == null ? '' : fmtFull(v); el.classList.remove('bad'); }
    }
    $('sel-len').textContent = has ? `${(sel.b - sel.a).toFixed(3)} s` : '';
    $('selinfo').textContent = has ? `${fmtTime(sel.a)} → ${fmtTime(sel.b)} · ${(sel.b - sel.a).toFixed(3)} s` : '';
    $('selinfo').title = has ? 'Selection (I / O to set, Esc to clear)' : '';
    $('b-zsel').disabled = !has;
  }

  // ------------------------------------------------------------------ timeline interaction
  let drag = null, lastScrub = 0, scrubT = null;
  const localPos = (e) => { const r = overlayC.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  overlayC.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) { return; }
    hideMenu();
    graph.ensure();
    const { x, y } = localPos(e);
    if (x < GUTTER) { return; }
    overlayC.setPointerCapture(e.pointerId);
    const t = clamp(xToT(x), 0, duration());
    // grab the playhead (anywhere on its line) → scrub
    if (Math.abs(x - tToX(video.currentTime)) <= 5) {
      drag = { kind: 'scrub' };
      overlayC.style.cursor = 'ew-resize';
      return;
    }
    // ruler: drag pans the view, a plain click jumps there
    if (y < RULER) {
      drag = { kind: 'pan', x, t0: view.t0, t1: view.t1, moved: false };
      overlayC.style.cursor = 'grabbing';
      return;
    }
    if (e.shiftKey && sel) {
      const anchor = Math.abs(t - sel.a) < Math.abs(t - sel.b) ? sel.b : sel.a;
      drag = { kind: 'select', anchor };
      sel = { a: Math.min(anchor, t), b: Math.max(anchor, t) };
      updateSelInfo();
      return;
    }
    drag = { kind: 'pending', x, t };
  });
  overlayC.addEventListener('pointermove', (e) => {
    const { x, y } = localPos(e);
    hoverX = x;
    if (!drag) {
      const onHead = x >= GUTTER && Math.abs(x - tToX(video.currentTime)) <= 5;
      overlayC.style.cursor = onHead ? 'ew-resize' : x < GUTTER && y >= RULER ? 'ns-resize' : y < RULER ? 'grab' : '';
    }
    updateHover(x, y);
    if (!drag) { return; }
    const t = clamp(xToT(x), 0, duration());
    if (drag.kind === 'pending' && Math.abs(x - drag.x) > 3) { drag = { kind: 'select', anchor: drag.t }; }
    if (drag.kind === 'select') {
      sel = { a: Math.min(drag.anchor, t), b: Math.max(drag.anchor, t) };
      updateSelInfo();
      // auto-scroll at the edges
      if (x > geo.w - 8) { setView(view.t0 + (view.t1 - view.t0) * 0.02, view.t1 + (view.t1 - view.t0) * 0.02); }
      if (x < GUTTER + 8) { setView(view.t0 - (view.t1 - view.t0) * 0.02, view.t1 - (view.t1 - view.t0) * 0.02); }
    } else if (drag.kind === 'pan') {
      if (Math.abs(x - drag.x) > 3) { drag.moved = true; }
      if (drag.moved) {
        const dt = ((x - drag.x) / geo.plotW) * (drag.t1 - drag.t0);
        setView(drag.t0 - dt, drag.t1 - dt);
      }
    } else if (drag.kind === 'scrub') {
      scrubT = t;
      if (performance.now() - lastScrub > 60) { lastScrub = performance.now(); seek(t); }
    }
  });
  overlayC.addEventListener('pointerup', (e) => {
    if (!drag) { return; }
    const { x } = localPos(e);
    if (drag.kind === 'pending') { sel = null; seek(clamp(xToT(x), 0, duration())); updateSelInfo(); }
    else if (drag.kind === 'select' && sel && sel.b - sel.a < 1 / (A.header ? A.header.sampleRate : 48000)) { sel = null; updateSelInfo(); }
    else if (drag.kind === 'select' && sel) { showMenu(e.clientX, e.clientY, 'selection'); }
    else if (drag.kind === 'scrub') { seek(clamp(xToT(x), 0, duration())); }
    else if (drag.kind === 'pan' && !drag.moved) { seek(clamp(xToT(x), 0, duration())); }
    drag = null;
    scrubT = null;
    overlayC.style.cursor = '';
  });
  overlayC.addEventListener('pointerleave', () => { hoverX = -1; hoverEl.style.display = 'none'; });
  const laneAt = (y) => geo.lanes.find((l) => y >= l.y && y < l.y + l.h);
  overlayC.addEventListener('dblclick', (e) => {
    const { x, y } = localPos(e);
    if (x < GUTTER) { const l = laneAt(y); if (l && l.kind !== 'loud') { resetVZoom(l.kind); } return; }
    if (sel) { setView(sel.a - (sel.b - sel.a) * 0.05, sel.b + (sel.b - sel.a) * 0.05); } else { fit(); }
  });
  overlayC.addEventListener('wheel', (e) => {
    e.preventDefault();
    const { x, y } = localPos(e);
    if (e.altKey || (x < GUTTER && y >= RULER)) {
      const l = laneAt(y);
      if (l && l.kind !== 'loud') {
        const dy = e.deltaY || e.deltaX;
        vZoom(Math.exp(dy * 0.0018), l.kind, l.kind === 'spec' ? clamp(1 - (y - l.y) / l.h, 0, 1) : undefined);
      }
      return;
    }
    const span = view.t1 - view.t0;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      const d = (e.deltaX || e.deltaY) / geo.plotW * span;
      setView(view.t0 + d, view.t1 + d);
    } else {
      zoom(Math.exp(e.deltaY * 0.0018), xToT(localPos(e).x));
    }
  }, { passive: false });

  function updateHover(x, y) {
    if (x < GUTTER) { hoverEl.style.display = 'none'; return; }
    const t = clamp(xToT(x), 0, duration());
    const lines = [fmtTime(t, Math.max(3, rulerDecimals(niceStep(view.t1 - view.t0, geo.plotW) / 5)))];
    const lane = geo.lanes.find((l) => y >= l.y && y < l.y + l.h);
    const h = A.header;
    if (lane && h) {
      if (lane.kind === 'wave' && waveMode !== 'buckets') {
        // sample level: the nearest sample of every channel
        const i = Math.round(t * h.sampleRate);
        lines[0] += `  ·  sample ${i.toLocaleString('en-US')}`;
        const names = h.names || AN.channelNames(h.layout, h.channels);
        for (let c = 0; c < h.channels; c++) {
          const v = rawAt(i, c);
          if (v == null) { continue; }
          lines.push(`${(names[c] || `Ch${c + 1}`).padEnd(4)} ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(5)}  ${fmtSmpl(toSmpl(v)).padStart(6)} smpl  ${fmtDb(dbOf(Math.abs(v)))} dBFS`);
        }
        if (ui.waveScale === 'lin') {
          const c = clamp(Math.floor(((y - lane.y) / lane.h) * h.channels), 0, h.channels - 1);
          const chH = lane.h / h.channels, mid = lane.y + c * chH + chH / 2, half = chH / 2 - 3;
          lines.push(`cursor ${fmtSmpl(toSmpl((clamp((mid - y) / half, -1, 1)) / ui.ampZoom))} smpl`);
        }
      } else if (lane.kind === 'wave' && A.buckets) {
        const c = clamp(Math.floor(((y - lane.y) / lane.h) * h.channels), 0, h.channels - 1);
        const b = Math.floor(t * h.bucketsPerSec);
        if (b < A.buckets) {
          const o = b * h.channels * 3 + c * 3;
          const pk = Math.max(Math.abs(A.peaks[o]), Math.abs(A.peaks[o + 1])) / 32767;
          lines.push(`${(h.names || [])[c] || `Ch${c + 1}`}  peak ${fmtDb(dbOf(pk))} dBFS  rms ${fmtDb(dbOf(A.peaks[o + 2] / 32767))}`);
        }
        const chH = lane.h / h.channels, mid = lane.y + c * chH + chH / 2, half = chH / 2 - 3;
        lines.push(`cursor ${fmtDb(fracDb(clamp((mid - y) / half, -1, 1)))} dBFS`);
      } else if (lane.kind === 'spec' && A.melFrames) {
        const ax = specAxis();
        const u = ui.specLo + clamp(1 - (y - lane.y) / lane.h, 0, 1) * (ui.specHi - ui.specLo);
        const f = ax.fromU(u);
        const v = specValueAt(t, f);
        lines.push(`${fmtHz(f)}${v == null ? '' : `  ${fmtDb(v)} dB`}`);
      } else if (lane.kind === 'loud' && A.loud) {
        const i = Math.floor(t / h.loudHopSec);
        if (i < A.loud) { lines.push(`M ${fmtDb(A.mom[i])}  S ${fmtDb(A.st[i])} LUFS`); }
      }
    }
    if (sel && t >= sel.a && t <= sel.b) { lines.push(`selection ${(sel.b - sel.a).toFixed(3)} s`); }
    hoverEl.textContent = lines.join('\n');
    hoverEl.style.display = 'block';
  }

  // overview strip
  overviewC.addEventListener('pointerdown', (e) => {
    overviewC.setPointerCapture(e.pointerId);
    const w = overviewC.getBoundingClientRect().width, d = duration();
    const span = view.t1 - view.t0;
    const at = (ev) => (ev.offsetX / w) * d;
    const t = at(e);
    const grab = t >= view.t0 && t <= view.t1 ? t - view.t0 : span / 2;
    setView(t - grab, t - grab + span);
    const move = (ev) => { const tt = at(ev); setView(tt - grab, tt - grab + span); };
    overviewC.addEventListener('pointermove', move);
    overviewC.addEventListener('pointerup', () => overviewC.removeEventListener('pointermove', move), { once: true });
  });

  // ------------------------------------------------------------------ timeline menu (selection popup + right-click)
  const menu = $('ctxmenu');
  let menuAt = 0; // time under the pointer when the menu opened
  function hideMenu() { menu.classList.remove('show'); }
  /** @param {'selection' | 'context'} why */
  function showMenu(cx, cy, why) {
    const items = [];
    const why2 = canExport ? '' : ' (needs ffmpeg)';
    if (sel) {
      const looping = ui.loop && isPlaying() && video.currentTime >= sel.a - 0.05 && video.currentTime <= sel.b + 0.05;
      items.push(`<div class="head">${fmtTime(sel.a)} → ${fmtTime(sel.b)} · ${(sel.b - sel.a).toFixed(3)} s</div>`);
      items.push(`<button data-a="play">${icon('play2')}Play selection</button>`);
      items.push(`<button data-a="loop" class="${looping ? 'on' : ''}">${icon('loop')}${looping ? 'Stop looping' : 'Loop selection'}<kbd>⇧R</kbd></button>`);
      items.push(`<button data-a="zoom">${icon('sel')}Zoom to selection<kbd>Z</kbd></button>`);
      items.push('<hr>');
      items.push(`<button data-a="wav" ${canExport ? '' : 'disabled'} title="24-bit PCM${why2}">${icon('save')}Export as WAV…</button>`);
      items.push(`<button data-a="flac" ${canExport ? '' : 'disabled'} title="24-bit FLAC${why2}">${icon('save')}Export as FLAC…</button>`);
      items.push('<hr>');
      items.push(`<button data-a="clear">${icon('x')}Clear selection<kbd>Esc</kbd></button>`);
    } else {
      items.push(`<div class="head">${fmtTime(menuAt)}</div>`);
      items.push(`<button data-a="playhere">${icon('play2')}Play from here</button>`);
      items.push(`<button data-a="start">${icon('pin')}Selection starts here<kbd>I</kbd></button>`);
      items.push(`<button data-a="fit">${icon('fit')}Show everything<kbd>0</kbd></button>`);
      items.push(`<button data-a="copy">${icon('save')}Copy this time</button>`);
    }
    menu.innerHTML = items.join('');
    menu.dataset.why = why;
    menu.classList.add('show');
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.round(clamp(cx + 6, 4, window.innerWidth - r.width - 4))}px`;
    menu.style.top = `${Math.round(cy + 8 + r.height > window.innerHeight ? Math.max(4, cy - r.height - 8) : cy + 8)}px`;
  }
  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) { return; }
    graph.ensure();
    const a = b.dataset.a;
    hideMenu();
    if (a === 'play' && sel) { seek(sel.a); void video.play().catch(() => {}); }
    else if (a === 'loop') { loopSelection(); }
    else if (a === 'zoom') { $('b-zsel').click(); }
    else if (a === 'wav' || a === 'flac') { exportSel(a); }
    else if (a === 'clear') { sel = null; updateSelInfo(); }
    else if (a === 'playhere') { seek(menuAt); void video.play().catch(() => {}); }
    else if (a === 'start') { sel = { a: menuAt, b: duration() }; updateSelInfo(); }
    else if (a === 'fit') { fit(); resetVZoom(); }
    else if (a === 'copy') {
      const tt = fmtFull(menuAt);
      navigator.clipboard.writeText(tt).then(() => core.showStatus(`Copied ${tt}`), () => {});
    }
  });
  overlayC.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const { x } = localPos(e);
    menuAt = clamp(xToT(Math.max(GUTTER, x)), 0, duration());
    showMenu(e.clientX, e.clientY, 'context');
  });
  window.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) { hideMenu(); } });
  lanesEl.addEventListener('wheel', hideMenu, { passive: true });

  // ------------------------------------------------------------------ keyboard
  window.addEventListener('keydown', (e) => {
    const tag = e.target && e.target.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && e.target.type !== 'range')) { return; }
    if (e.ctrlKey || e.metaKey || e.altKey) { return; }
    const k = e.key;
    let handled = true;
    graph.ensure();
    switch (k) {
      case ' ': case 'k': case 'K': togglePlay(); break;
      case 'j': case 'J': seek(video.currentTime - 5); break;
      case 'l': case 'L': seek(video.currentTime + 5); break;
      case 'ArrowLeft': seek(video.currentTime - (e.shiftKey ? 10 : 1)); break;
      case 'ArrowRight': seek(video.currentTime + (e.shiftKey ? 10 : 1)); break;
      case ',': step(-1); break;
      case '.': step(1); break;
      case 'Home': seek(0); break;
      case 'End': seek(duration()); break;
      case 'ArrowUp': ui.volumeDb = clamp(ui.volumeDb + 1, -60, 12); applyVolume(); break;
      case 'ArrowDown': ui.volumeDb = clamp(ui.volumeDb - 1, -60, 12); applyVolume(); break;
      case 'm': case 'M': ui.muted = !ui.muted; applyVolume(); break;
      case 'r': case 'R':
        if (e.shiftKey && sel) { loopSelection(); } else { ui.loop = !ui.loop; save(); syncControls(); }
        break;
      case 'i': case 'I': sel = { a: video.currentTime, b: sel && sel.b > video.currentTime ? sel.b : duration() }; updateSelInfo(); break;
      case 'o': case 'O': sel = { a: sel && sel.a < video.currentTime ? sel.a : 0, b: video.currentTime }; updateSelInfo(); break;
      case 'Escape': if (menu.classList.contains('show')) { hideMenu(); } else if ($('help').classList.contains('show')) { $('help').classList.remove('show'); } else { sel = null; updateSelInfo(); } break;
      case '+': case '=': zoom(0.5); break;
      case '-': case '_': zoom(2); break;
      case '0': fit(); resetVZoom(); break;
      case 'z': case 'Z': $('b-zsel').click(); break;
      case 's': case 'S': setSpecMode({ mel: 'linear', linear: 'log', log: 'mel' }[ui.specMode] || 'mel'); break;
      case '1': case '2': case '3': {
        const key = ['wave', 'spec', 'loud'][Number(k) - 1];
        ui.lanes[key] = !ui.lanes[key];
        if (!ui.lanes.wave && !ui.lanes.spec && !ui.lanes.loud) { ui.lanes[key] = true; }
        save(); syncControls(); dirtyStatic = true;
        break;
      }
      case '[': video.playbackRate = Math.max(0.25, Math.round((video.playbackRate - 0.25) * 4) / 4); break;
      case ']': video.playbackRate = Math.min(4, Math.round((video.playbackRate + 0.25) * 4) / 4); break;
      case 'a': case 'A': $('b-panel').click(); break;
      case 'f': case 'F': toggleFullscreen(); break;
      case '?': $('help').classList.toggle('show'); break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); }
  });
  // The AudioContext needs a gesture; build the graph on the first one.
  window.addEventListener('pointerdown', () => { if (graph.ensure()) { applyVolume(); renderInfo(); buildStrips(); } }, { capture: true, once: true });

  // ------------------------------------------------------------------ frame loop
  let prevT = 0, lastLevels = null, lastTimeText = '', lastDuration = -1;
  /** Loop the selection (or the whole file): runs every frame and on timeupdate, so a slow frame rate can't overshoot much. */
  function checkLoop() {
    const t = video.currentTime, d = duration();
    if (ui.loop && isPlaying() && d) {
      const a = sel ? sel.a : 0, b = sel ? sel.b : d - 0.05;
      if (prevT < b && t >= b) { seek(a); prevT = a; return; }
    }
    prevT = t;
  }
  video.addEventListener('timeupdate', checkLoop);
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    const t = video.currentTime;
    const d = duration();

    checkLoop();

    // follow the playhead
    if (ui.follow && isPlaying() && !drag && d) {
      const span = view.t1 - view.t0;
      if (t > view.t1 - span * 0.02 || t < view.t0) { setView(t - span * 0.05, t - span * 0.05 + span); }
    }

    const text = fmtTime(t, 3, d >= 3600);
    if (text !== lastTimeText) {
      $('t-cur').textContent = text;
      lastTimeText = text;
    }
    // Metadata may arrive while playback is paused and the current time stays at zero.
    if (d !== lastDuration) {
      $('t-dur').textContent = fmtTime(d, 3, d >= 3600);
      lastDuration = d;
    }
    const playing = isPlaying();
    if (frame.playing !== playing) {
      $('b-play').innerHTML = icon(playing ? 'pause' : 'play');
      frame.playing = playing;
    }

    if (ui.panelOpen) {
      const running = A.state === 'running';
      if (dirtyStatic && (!running || now - lastStaticDraw > 250)) { drawStatic(); dirtyStatic = false; }
      drawOverlay();
      drawOverview();
      if (ui.tab === 'levels' || ui.tab === 'spectrum') {
        const levels = graph.meters();
        lastLevels = levels;
        if (ui.tab === 'levels') { drawMeters(levels, dt); drawCorr(levels); }
        else { drawSpectrum(); drawScope(levels); }
      }
    }
  }

  video.addEventListener('loadedmetadata', () => {
    if (view.t1 <= 1 || !A.header) { fit(); }
    renderInfo();
    updateBadges();
  });
  video.addEventListener('ended', () => {
    if (ui.loop) { seek(sel ? sel.a : 0); void video.play().catch(() => {}); }
  });
  window.addEventListener('vp:path', () => { configureChannels(); updateBadges(); renderInfo(); });
  window.addEventListener('vp:nocors', () => { graph.exclude(video); });

  // ------------------------------------------------------------------ messages
  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'load':
        setTimeout(updateBadges, 0);
        break;
      case 'mediaInfo':
        mediaInfo = msg.info;
        canExport = !!msg.canExport;
        remote = msg.remote || '';
        configureChannels();
        updateBadges();
        renderInfo();
        updateSelInfo();
        break;
      case 'analysis':
        if (msg.phase === 'header') { ingestHeader(msg.header); }
        else if (msg.phase === 'delta') { ingestDelta(msg.delta); }
        else if (msg.phase === 'done') { ingestDone(msg.stats); }
        else { setAnalysisState(msg.phase, msg.message || ''); }
        break;
      case 'prefs': { // another player changed the shared settings
        const live = pick(msg.prefs, LIVE);
        for (const k of Object.keys(live)) { sent[k] = JSON.stringify(live[k]); }
        if (LIVE.some((k) => k in live && live[k] !== ui[k])) { Object.assign(ui, live); vscode.setState(Object.assign({}, vscode.getState() || {}, { ui })); applyTheme(); }
        break;
      }
      case 'samples':
        ingestRaw(msg);
        break;
    }
  });

  // ------------------------------------------------------------------ start
  applyTheme();
  if (document.fonts) {
    void Promise.all(['400', '600'].map((w) => document.fonts.load(`${w} 11px "Plex Mono"`)))
      .then(() => { dirtyStatic = dirtyOverview = true; }, () => {});
  }
  syncControls();
  applyPanel();
  applyPitch();
  applyVolume();
  graph.setFftSize(ui.fft);
  renderLoudStats();
  renderInfo();
  buildStrips();
  updateProgress();
  window.__videoPlayerRaw = RAW;
  window.__videoPlayerUi = { A, view, ui, graph, get waveMode() { return waveMode; }, get sel() { return sel; }, set sel(v) { sel = v; updateSelInfo(); } };
  requestAnimationFrame(frame);
})();
