// @ts-check
// WebAudio routing for the player: every sound source (the <video>'s own audio, or the hidden
// <audio> that plays the converted / WASM-decoded track) goes through one graph:
//
//   sources → input (up to 8 ch) → splitter → per-channel strip (mute/solo/trim/polarity)
//           → matrix (identity, ITU stereo downmix, mono, or L/R swap) → master gain → speakers
//
// Taps: an analyser per input channel (pre-fader meters), L/R output analysers (meters, phase
// scope, correlation) and a spectrum analyser on the output.
// The AudioContext must be created from a user gesture, so ensure() is called on the first click/key.
(function () {
  const MAX_CH = 8;
  const K = Math.SQRT1_2;
  /** Stereo downmix coefficients per FFmpeg channel bit (no normalization, LFE dropped, like Chromium). */
  const COEF = /** @type {Record<number, [number, number]>} */ ({
    0x1: [1, 0], 0x2: [0, 1], 0x4: [K, K], 0x8: [0, 0], 0x10: [K, 0], 0x20: [0, K], 0x40: [1, 0], 0x80: [0, 1],
    0x100: [K * K, K * K], 0x200: [K, 0], 0x400: [0, K],
  });
  const DEFAULT_LAYOUT = /** @type {Record<number, number>} */ ({
    1: 0x4, 2: 0x3, 3: 0x7, 4: 0x33, 5: 0x37, 6: 0x3f, 7: 0x70f, 8: 0x63f,
  });

  const dbToGain = (/** @type {number} */ db) => Math.pow(10, db / 20);

  class AudioGraph {
    /** @param {HTMLMediaElement[]} elements */
    constructor(elements) {
      this.elements = elements;
      /** @type {AudioContext | null} */
      this.ctx = null;
      /** @type {Set<HTMLMediaElement>} elements routed through the graph */
      this.routed = new Set();
      /** @type {Set<HTMLMediaElement>} elements that must not be routed (no CORS) */
      this.excluded = new Set();
      this.channels = 2;
      this.layout = 0x3;
      this.strips = Array.from({ length: MAX_CH }, () => ({ mute: false, solo: false, trimDb: 0, invert: false }));
      this.mono = false;
      this.swap = false;
      this.masterDb = 0;
      this.muted = false;
      this.failed = false;
    }

    get active() { return !!this.ctx && this.ctx.state === 'running'; }

    /** Creates the graph (call from a user gesture) and resumes the context. */
    ensure() {
      if (this.failed) { return false; }
      try {
        if (!this.ctx) { this.build(); }
        const ctx = /** @type {AudioContext} */ (this.ctx);
        if (ctx.state !== 'running') { void ctx.resume(); }
        for (const el of this.elements) { this.route(el); }
        return true;
      } catch (e) {
        console.warn('[video-player] WebAudio unavailable, using element volume', e);
        this.failed = true;
        this.applyFallbackVolume();
        return false;
      }
    }

    build() {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      this.ctx = ctx;
      const input = ctx.createGain();
      input.channelCountMode = 'max';
      input.channelInterpretation = 'discrete';
      const splitter = ctx.createChannelSplitter(MAX_CH);
      input.connect(splitter);
      this.input = input;

      this.inAnalysers = [];
      this.stripNodes = [];
      for (let i = 0; i < MAX_CH; i++) {
        const a = ctx.createAnalyser();
        a.fftSize = 2048;
        a.smoothingTimeConstant = 0;
        splitter.connect(a, i);
        this.inAnalysers.push(a);
        const g = ctx.createGain();
        splitter.connect(g, i);
        this.stripNodes.push(g);
      }

      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      const outSplit = ctx.createChannelSplitter(2);
      this.master.connect(outSplit);
      this.outAnalysers = [0, 1].map((i) => {
        const a = ctx.createAnalyser();
        a.fftSize = 2048;
        a.smoothingTimeConstant = 0;
        outSplit.connect(a, i);
        return a;
      });
      this.spectrum = ctx.createAnalyser();
      this.spectrum.fftSize = 8192;
      this.spectrum.smoothingTimeConstant = 0.55;
      this.spectrum.minDecibels = -120;
      this.spectrum.maxDecibels = 0;
      this.master.connect(this.spectrum);

      /** @type {GainNode[][]} matrix[i][j]: input channel i → output channel j */
      this.matrix = [];
      /** @type {ChannelMergerNode | null} */
      this.merger = null;
      this.rebuildMatrix();
      this.applyGains();
      this.buf = new Float32Array(2048);
    }

    /** @param {HTMLMediaElement} el */
    route(el) {
      if (!this.ctx || this.routed.has(el) || this.excluded.has(el)) { return; }
      const src = this.ctx.createMediaElementSource(el);
      src.connect(/** @type {GainNode} */ (this.input));
      el.volume = 1;
      el.muted = false;
      this.routed.add(el);
    }

    /** Keep an element out of the graph (e.g. a cross-origin video without CORS). @param {HTMLMediaElement} el */
    exclude(el) {
      this.excluded.add(el);
      this.applyFallbackVolume();
    }

    /** Source channel count and layout, from the analysis or media info. @param {number} n @param {number} [layout] */
    setChannels(n, layout) {
      const ch = Math.max(1, Math.min(MAX_CH, n || 2));
      const lay = layout || DEFAULT_LAYOUT[ch] || 0;
      if (ch === this.channels && lay === this.layout) { return; }
      this.channels = ch;
      this.layout = lay;
      if (this.ctx) { this.rebuildMatrix(); this.applyGains(); }
    }

    /** Output channel count: the full layout when the device has the outputs, otherwise stereo. */
    get outputChannels() {
      if (!this.ctx) { return 2; }
      const max = this.ctx.destination.maxChannelCount;
      return !this.mono && this.channels > 2 && max >= this.channels ? this.channels : 2;
    }

    rebuildMatrix() {
      const ctx = /** @type {AudioContext} */ (this.ctx);
      for (const row of this.matrix) { for (const g of row) { g.disconnect(); } }
      if (this.merger) { this.merger.disconnect(); }
      const outs = this.outputChannels;
      const merger = ctx.createChannelMerger(outs);
      this.merger = merger;
      merger.connect(/** @type {GainNode} */ (this.master));
      ctx.destination.channelCount = Math.min(ctx.destination.maxChannelCount, outs);
      ctx.destination.channelInterpretation = outs > 2 ? 'discrete' : 'speakers';
      this.matrix = [];
      for (let i = 0; i < MAX_CH; i++) {
        const row = [];
        for (let j = 0; j < outs; j++) {
          const g = ctx.createGain();
          g.gain.value = 0;
          /** @type {GainNode[]} */ (this.stripNodes)[i].connect(g);
          g.connect(merger, 0, j);
          row.push(g);
        }
        this.matrix.push(row);
      }
      this.applyMatrix();
    }

    /** Fills the matrix for the current layout and the mono / swap switches. */
    applyMatrix() {
      const outs = this.outputChannels;
      const n = this.channels;
      const bits = [];
      for (let bit = 1; bits.length < n && bit <= 0x40000000; bit *= 2) { if (this.layout & bit) { bits.push(bit); } }
      while (bits.length < n) { bits.push(0); }
      for (let i = 0; i < MAX_CH; i++) {
        for (let j = 0; j < outs; j++) {
          let v = 0;
          if (i < n) {
            if (outs > 2) {
              v = i === j ? 1 : 0;
            } else if (n === 1) {
              v = 1;
            } else if (n === 2) {
              v = (this.swap ? 1 - i : i) === j ? 1 : 0;
            } else {
              const c = COEF[bits[i]] || [K, K];
              v = this.swap ? c[1 - j] : c[j];
            }
            if (this.mono) {
              // Mono: average of what each side would get.
              const c = n === 1 ? [1, 1] : n === 2 ? (i === 0 ? [1, 0] : [0, 1]) : (COEF[bits[i]] || [K, K]);
              v = (c[0] + c[1]) / 2;
            }
          }
          this.matrix[i][j].gain.value = v;
        }
      }
    }

    applyGains() {
      if (!this.ctx) { this.applyFallbackVolume(); return; }
      const anySolo = this.strips.slice(0, this.channels).some((s) => s.solo);
      this.strips.forEach((s, i) => {
        const on = anySolo ? s.solo : !s.mute;
        const g = on ? dbToGain(s.trimDb) * (s.invert ? -1 : 1) : 0;
        /** @type {GainNode[]} */ (this.stripNodes)[i].gain.setTargetAtTime(g, this.ctx.currentTime, 0.01);
      });
      const master = this.muted ? 0 : (this.masterDb <= -60 ? 0 : dbToGain(this.masterDb));
      /** @type {GainNode} */ (this.master).gain.setTargetAtTime(master, this.ctx.currentTime, 0.01);
      this.applyFallbackVolume();
    }

    /** Elements outside the graph follow the master volume as well as an element can (max 0 dB). */
    applyFallbackVolume() {
      const v = this.muted || this.masterDb <= -60 ? 0 : Math.min(1, dbToGain(this.masterDb));
      for (const el of this.elements) {
        if (this.routed.has(el)) { continue; }
        el.volume = v;
        el.muted = this.muted;
      }
    }

    /** @param {number} db */
    setMaster(db) { this.masterDb = db; this.applyGains(); }
    /** @param {boolean} m */
    setMuted(m) { this.muted = m; this.applyGains(); }
    /** @param {number} i @param {Partial<{ mute: boolean, solo: boolean, trimDb: number, invert: boolean }>} p */
    setStrip(i, p) { Object.assign(this.strips[i], p); this.applyGains(); }
    /** @param {boolean} on */
    setMono(on) {
      const before = this.outputChannels;
      this.mono = on;
      if (this.ctx && before !== this.outputChannels) { this.rebuildMatrix(); } else if (this.ctx) { this.applyMatrix(); }
    }
    /** @param {boolean} on */
    setSwap(on) { this.swap = on; if (this.ctx) { this.applyMatrix(); } }
    resetStrips() {
      for (const s of this.strips) { Object.assign(s, { mute: false, solo: false, trimDb: 0, invert: false }); }
      this.mono = false; this.swap = false;
      if (this.ctx) { this.rebuildMatrix(); this.applyGains(); }
    }

    /** @param {AnalyserNode} a */
    level(a) {
      const b = /** @type {Float32Array} */ (this.buf);
      a.getFloatTimeDomainData(b);
      let peak = 0, sq = 0;
      for (let i = 0; i < b.length; i++) {
        const v = b[i];
        const x = v < 0 ? -v : v;
        if (x > peak) { peak = x; }
        sq += v * v;
      }
      return { peak, rms: Math.sqrt(sq / b.length) };
    }

    /** Current levels: input channels (pre-fader), output L/R and the L/R correlation. */
    meters() {
      if (!this.ctx) { return null; }
      const inputs = [];
      for (let i = 0; i < this.channels; i++) { inputs.push(this.level(/** @type {AnalyserNode[]} */ (this.inAnalysers)[i])); }
      const outs = /** @type {AnalyserNode[]} */ (this.outAnalysers);
      const l = new Float32Array(2048), r = new Float32Array(2048);
      outs[0].getFloatTimeDomainData(l);
      outs[1].getFloatTimeDomainData(r);
      let lp = 0, rp = 0, ls = 0, rs = 0, lr = 0;
      for (let i = 0; i < l.length; i++) {
        const a = l[i], b = r[i];
        lp = Math.max(lp, Math.abs(a)); rp = Math.max(rp, Math.abs(b));
        ls += a * a; rs += b * b; lr += a * b;
      }
      const correlation = ls > 1e-9 && rs > 1e-9 ? lr / Math.sqrt(ls * rs) : null;
      return {
        inputs,
        outputs: [{ peak: lp, rms: Math.sqrt(ls / l.length) }, { peak: rp, rms: Math.sqrt(rs / r.length) }],
        correlation, scopeL: l, scopeR: r,
      };
    }

    /** @param {number} size */
    setFftSize(size) { if (this.spectrum) { this.spectrum.fftSize = size; } }

    /** Output spectrum in dB, or null before the graph exists. */
    spectrumDb() {
      if (!this.spectrum) { return null; }
      const d = new Float32Array(this.spectrum.frequencyBinCount);
      this.spectrum.getFloatFrequencyData(d);
      return d;
    }
  }

  // @ts-ignore
  window.VideoPlayerAudioGraph = AudioGraph;
})();
