// @ts-check
// Offline audio analysis shared by the extension host (worker thread, fed by ffmpeg) and the
// webview (fed by the WASM decoder). Feed it planar Float32 PCM in order; it produces:
//
//   peaks      per channel, per bucket: min, max, RMS (Int16, full scale = 32767)
//   mel        mel spectrogram of the channel mix, 0..255 = -120..0 dBFS (Uint8, frame-major)
//              (HTK mel scale, triangular filters with unit peak, no area norm, Hann window, power:
//              the torchaudio.transforms.MelSpectrogram defaults, referenced to a full-scale sine)
//   lin        linear-frequency STFT power spectrogram of the same frames, 0 Hz…Nyquist, ≤1024 bins
//   loudness   EBU R128 momentary (400 ms) and short-term (3 s) loudness every 100 ms (LUFS)
//   stats      integrated loudness, loudness range, per-channel peak / RMS / DC / clipped samples
//
// Results come out in increments (takeDelta) so the view can draw while the file is analysed.
// Resolution adapts to the duration so a long file stays a few MB.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  // @ts-ignore
  else { root.VideoPlayerAnalysis = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  const VERSION = 2;
  const FL = 0x1, FR = 0x2, FC = 0x4, LFE = 0x8;
  const DEFAULT_LAYOUT = /** @type {Record<number, number>} */ ({
    1: 0x4, 2: 0x3, 3: 0x7, 4: 0x33, 5: 0x37, 6: 0x3f, 7: 0x70f, 8: 0x63f,
  });
  const CHANNEL_NAMES = /** @type {Record<number, string>} */ ({
    0x1: 'L', 0x2: 'R', 0x4: 'C', 0x8: 'LFE', 0x10: 'Ls', 0x20: 'Rs', 0x40: 'Lc', 0x80: 'Rc',
    0x100: 'Cs', 0x200: 'Lss', 0x400: 'Rss',
  });
  const MAX_BUCKETS = 200000;  // per channel
  const MAX_MEL_FRAMES = 20000;
  const MEL_BINS = 128;
  const DB_FLOOR = -120;
  const LOUD_HOP = 0.1;        // seconds per loudness step

  /** Channel names for a layout, in channel order. @param {number} layout @param {number} n */
  function channelNames(layout, n) {
    const names = [];
    // Back pair alone (5.1) reads as the surrounds; with side channels too (7.1) it is the back pair.
    const both = (layout & 0x30) && (layout & 0x600);
    for (let bit = 1; names.length < n && bit <= 0x40000000; bit *= 2) {
      if (!(layout & bit)) { continue; }
      let name = CHANNEL_NAMES[bit];
      if (bit === 0x10) { name = both ? 'Lb' : 'Ls'; }
      if (bit === 0x20) { name = both ? 'Rb' : 'Rs'; }
      if (bit === 0x200) { name = 'Ls'; }
      if (bit === 0x400) { name = 'Rs'; }
      names.push(name || `Ch${names.length + 1}`);
    }
    if (n === 1 && layout === FC) { return ['M']; }
    while (names.length < n) { names.push(`Ch${names.length + 1}`); }
    return names;
  }

  /** BS.1770 channel weight: LFE excluded, surrounds +1.5 dB. @param {number} bit */
  function loudnessWeight(bit) {
    if (bit === LFE) { return 0; }
    if (bit === FL || bit === FR || bit === FC || bit === 0x40 || bit === 0x80 || bit === 0) { return 1; }
    return 1.41;
  }

  /** K-weighting (pre-filter + RLB high-pass) for any sample rate, as in libebur128. @param {number} fs */
  function kWeighting(fs) {
    let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    let K = Math.tan(Math.PI * f0 / fs);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const pb = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0];
    const pa = [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
    f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / fs);
    a0 = 1 + K / Q + K * K;
    const rb = [1, -2, 1];
    const ra = [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0];
    return { pb, pa, rb, ra };
  }

  /** In-place radix-2 complex FFT. */
  class FFT {
    /** @param {number} n power of two */
    constructor(n) {
      this.n = n;
      this.rev = new Uint32Array(n);
      const bits = Math.log2(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) { r = (r << 1) | ((i >> b) & 1); }
        this.rev[i] = r;
      }
      this.cos = new Float64Array(n / 2);
      this.sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        this.cos[i] = Math.cos(-2 * Math.PI * i / n);
        this.sin[i] = Math.sin(-2 * Math.PI * i / n);
      }
    }

    /** @param {Float64Array} re @param {Float64Array} im */
    run(re, im) {
      const n = this.n, rev = this.rev;
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2, step = n / size;
        for (let start = 0; start < n; start += size) {
          for (let k = 0; k < half; k++) {
            const wr = this.cos[k * step], wi = this.sin[k * step];
            const a = start + k, b = a + half;
            const xr = re[b] * wr - im[b] * wi;
            const xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi;
            re[a] += xr; im[a] += xi;
          }
        }
      }
    }
  }

  const hzToMel = (/** @type {number} */ f) => 2595 * Math.log10(1 + f / 700);
  const melToHz = (/** @type {number} */ m) => 700 * (Math.pow(10, m / 2595) - 1);

  /**
   * Triangular mel filters over FFT bins. Every filter gets at least its nearest bin, so the
   * narrow low filters are never empty.
   * @returns {{ start: number, weights: Float64Array }[]}
   */
  function melFilters(/** @type {number} */ fftSize, /** @type {number} */ sr, /** @type {number} */ bins,
    /** @type {number} */ fmin, /** @type {number} */ fmax) {
    const m0 = hzToMel(fmin), m1 = hzToMel(fmax);
    const edges = [];
    for (let i = 0; i < bins + 2; i++) { edges.push(melToHz(m0 + (m1 - m0) * i / (bins + 1))); }
    const binHz = sr / fftSize;
    const filters = [];
    for (let b = 0; b < bins; b++) {
      const lo = edges[b], mid = edges[b + 1], hi = edges[b + 2];
      const kLo = Math.max(0, Math.floor(lo / binHz)), kHi = Math.min(fftSize / 2, Math.ceil(hi / binHz));
      const w = new Float64Array(kHi - kLo + 1);
      let sum = 0;
      for (let k = kLo; k <= kHi; k++) {
        const f = k * binHz;
        const v = f < mid ? (f - lo) / (mid - lo) : (hi - f) / (hi - mid);
        w[k - kLo] = Math.max(0, v);
        sum += w[k - kLo];
      }
      // Same weights as torchaudio's melscale_fbanks(norm=None, mel_scale='htk'). A filter too narrow
      // to contain any FFT bin (lowest bands, small FFT) would be all zero there; use its nearest bin.
      if (sum === 0) { w[Math.min(w.length - 1, Math.max(0, Math.round(mid / binHz) - kLo))] = 1; }
      filters.push({ start: kLo, weights: w });
    }
    return filters;
  }

  class AudioAnalyzer {
    /**
     * @param {{ sampleRate: number, channels: number, layout?: number, duration: number }} o
     *   duration may be an estimate; buffers grow if the audio runs longer.
     */
    constructor(o) {
      const sr = this.sampleRate = o.sampleRate;
      const ch = this.channels = Math.max(1, Math.min(8, o.channels));
      this.layout = o.layout && bitCount(o.layout) === ch ? o.layout : (DEFAULT_LAYOUT[ch] || 0);
      this.names = channelNames(this.layout, ch);
      const bits = [];
      for (let bit = 1; bits.length < ch && bit <= 0x40000000; bit *= 2) { if (this.layout & bit) { bits.push(bit); } }
      while (bits.length < ch) { bits.push(0); }
      this.bits = bits;
      const duration = Math.max(1, o.duration || 60);
      this.duration = duration;

      // Waveform buckets.
      const perSec = Math.max(20, Math.min(400, Math.floor(MAX_BUCKETS / duration)));
      this.bucketSamples = Math.max(1, Math.round(sr / perSec));
      this.bucketsPerSec = sr / this.bucketSamples;
      this.peaks = new Int16Array(Math.ceil(duration * this.bucketsPerSec + 16) * ch * 3);
      this.bucketCount = 0;
      this.bMin = new Float64Array(ch).fill(Infinity);
      this.bMax = new Float64Array(ch).fill(-Infinity);
      this.bSq = new Float64Array(ch);
      this.bFill = 0;

      // Mel spectrogram of the mix.
      this.fftSize = sr > 64000 ? 4096 : 2048;
      this.hop = Math.max(Math.round(sr * 0.005), Math.ceil(duration * sr / MAX_MEL_FRAMES));
      this.melHopSec = this.hop / sr;
      this.fmin = 20;
      this.fmax = Math.min(sr / 2, 24000);
      this.filters = melFilters(this.fftSize, sr, MEL_BINS, this.fmin, this.fmax);
      this.fft = new FFT(this.fftSize);
      this.window = new Float64Array(this.fftSize);
      for (let i = 0; i < this.fftSize; i++) { this.window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.fftSize); }
      this.powerRef = Math.pow(this.fftSize / 4, 2); // full-scale sine through a Hann window
      this.re = new Float64Array(this.fftSize);
      this.im = new Float64Array(this.fftSize);
      this.mel = new Uint8Array(Math.ceil(duration / this.melHopSec + 16) * MEL_BINS);
      // Linear STFT bins (pooled by summing power when the FFT has more than 1024 bins).
      this.linBins = Math.min(1024, this.fftSize / 2);
      this.linPool = this.fftSize / 2 / this.linBins;
      this.lin = new Uint8Array(Math.ceil(duration / this.melHopSec + 16) * this.linBins);
      this.melCount = 0;
      this.mixGain = [];
      let audible = 0;
      for (const b of bits) { if (b !== LFE) { audible++; } }
      for (const b of bits) { this.mixGain.push(b === LFE && ch > 1 ? 0 : 1 / Math.sqrt(Math.max(1, audible))); }
      // Mono mix kept from `mixStart` (absolute sample index); frames are centered at (k + 0.5) * hop.
      this.mix = new Float32Array(this.fftSize * 4);
      this.mixStart = -this.fftSize; // leading zeros so the first frame is centered on sample 0
      this.mixLen = this.fftSize;

      // Loudness (BS.1770 / EBU R128).
      const k = kWeighting(sr);
      this.k = k;
      this.kState = Array.from({ length: ch }, () => new Float64Array(8));
      this.weights = bits.map(loudnessWeight);
      if (ch === 1) { this.weights = [1]; }
      this.loudSamples = Math.round(sr * LOUD_HOP);
      this.loudAcc = new Float64Array(ch);
      this.loudFill = 0;
      this.subBlocks = [];          // weighted mean square per 100 ms
      this.momentary = new Float32Array(Math.ceil(duration / LOUD_HOP + 16));
      this.shortTerm = new Float32Array(this.momentary.length);
      this.loudCount = 0;

      // Per-channel statistics.
      this.peak = new Float64Array(ch);
      this.sumSq = new Float64Array(ch);
      this.sum = new Float64Array(ch);
      this.clipped = new Float64Array(ch);
      this.samples = 0;

      this.sent = { peaks: 0, mel: 0, loud: 0 };
    }

    /** Static description the view needs before any data. */
    header() {
      return {
        version: VERSION, sampleRate: this.sampleRate, channels: this.channels, layout: this.layout, names: this.names,
        duration: this.duration, bucketsPerSec: this.bucketsPerSec, melHopSec: this.melHopSec, melBins: MEL_BINS,
        fmin: this.fmin, fmax: this.fmax, fftSize: this.fftSize, dbFloor: DB_FLOOR, loudHopSec: LOUD_HOP,
        linBins: this.linBins, linMaxHz: this.sampleRate / 2,
      };
    }

    /** @param {Float32Array[]} planes one array per channel, same length */
    push(planes) {
      const n = planes[0].length;
      const ch = this.channels;
      // Statistics, peaks, loudness: one pass per channel.
      for (let c = 0; c < ch; c++) {
        const p = planes[c] || planes[0];
        let peak = this.peak[c], sumSq = this.sumSq[c], sum = this.sum[c], clipped = this.clipped[c];
        for (let i = 0; i < n; i++) {
          const v = p[i];
          const a = v < 0 ? -v : v;
          if (a > peak) { peak = a; }
          if (a >= 0.9999) { clipped++; }
          sumSq += v * v;
          sum += v;
        }
        this.peak[c] = peak; this.sumSq[c] = sumSq; this.sum[c] = sum; this.clipped[c] = clipped;
      }
      this.samples += n;
      this.pushPeaks(planes, n);
      this.pushLoudness(planes, n);
      this.pushMix(planes, n);
    }

    /** @param {Float32Array[]} planes @param {number} n */
    pushPeaks(planes, n) {
      const ch = this.channels, bs = this.bucketSamples;
      let i = 0;
      while (i < n) {
        const take = Math.min(n - i, bs - this.bFill);
        for (let c = 0; c < ch; c++) {
          const p = planes[c] || planes[0];
          let mn = this.bMin[c], mx = this.bMax[c], sq = this.bSq[c];
          for (let j = i; j < i + take; j++) {
            const v = p[j];
            if (v < mn) { mn = v; }
            if (v > mx) { mx = v; }
            sq += v * v;
          }
          this.bMin[c] = mn; this.bMax[c] = mx; this.bSq[c] = sq;
        }
        this.bFill += take;
        i += take;
        if (this.bFill === bs) { this.flushBucket(); }
      }
    }

    flushBucket() {
      if (this.bFill === 0) { return; }
      const ch = this.channels;
      const need = (this.bucketCount + 1) * ch * 3;
      if (need > this.peaks.length) { this.peaks = grow(this.peaks, need * 2); }
      const o = this.bucketCount * ch * 3;
      for (let c = 0; c < ch; c++) {
        this.peaks[o + c * 3] = q16(this.bMin[c]);
        this.peaks[o + c * 3 + 1] = q16(this.bMax[c]);
        this.peaks[o + c * 3 + 2] = q16(Math.sqrt(this.bSq[c] / this.bFill));
        this.bMin[c] = Infinity; this.bMax[c] = -Infinity; this.bSq[c] = 0;
      }
      this.bucketCount++;
      this.bFill = 0;
    }

    /** @param {Float32Array[]} planes @param {number} n */
    pushLoudness(planes, n) {
      const ch = this.channels, { pb, pa, rb, ra } = this.k, L = this.loudSamples;
      let i = 0;
      while (i < n) {
        const take = Math.min(n - i, L - this.loudFill);
        for (let c = 0; c < ch; c++) {
          if (this.weights[c] === 0) { continue; }
          const p = planes[c] || planes[0];
          const s = this.kState[c];
          let x1 = s[0], x2 = s[1], y1 = s[2], y2 = s[3], z1 = s[4], z2 = s[5];
          let acc = 0;
          for (let j = i; j < i + take; j++) {
            const x = p[j];
            const y = pb[0] * x + pb[1] * x1 + pb[2] * x2 - pa[0] * y1 - pa[1] * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            const z = rb[0] * y + rb[1] * s[6] + rb[2] * s[7] - ra[0] * z1 - ra[1] * z2;
            s[7] = s[6]; s[6] = y; z2 = z1; z1 = z;
            acc += z * z;
          }
          s[0] = x1; s[1] = x2; s[2] = y1; s[3] = y2; s[4] = z1; s[5] = z2;
          this.loudAcc[c] += acc;
        }
        this.loudFill += take;
        i += take;
        if (this.loudFill === L) { this.flushLoudness(); }
      }
    }

    flushLoudness() {
      let z = 0;
      for (let c = 0; c < this.channels; c++) {
        z += this.weights[c] * this.loudAcc[c] / this.loudFill;
        this.loudAcc[c] = 0;
      }
      this.loudFill = 0;
      this.subBlocks.push(z);
      const k = this.subBlocks.length;
      const mean = (/** @type {number} */ count) => {
        const from = Math.max(0, k - count);
        let s = 0;
        for (let i = from; i < k; i++) { s += this.subBlocks[i]; }
        return s / count; // missing history counts as silence
      };
      if (this.loudCount + 1 > this.momentary.length) {
        this.momentary = grow(this.momentary, this.momentary.length * 2);
        this.shortTerm = grow(this.shortTerm, this.shortTerm.length * 2);
      }
      this.momentary[this.loudCount] = lufs(mean(4));
      this.shortTerm[this.loudCount] = lufs(mean(30));
      this.loudCount++;
    }

    /** @param {Float32Array[]} planes @param {number} n */
    pushMix(planes, n) {
      // Append the mono mix.
      if (this.mixLen + n > this.mix.length) {
        const next = new Float32Array(Math.max(this.mix.length * 2, this.mixLen + n));
        next.set(this.mix.subarray(0, this.mixLen));
        this.mix = next;
      }
      const out = this.mix.subarray(this.mixLen, this.mixLen + n);
      for (let c = 0; c < this.channels; c++) {
        const g = this.mixGain[c];
        if (!g) { continue; }
        const p = planes[c] || planes[0];
        for (let i = 0; i < n; i++) { out[i] += g * p[i]; }
      }
      this.mixLen += n;
      this.runFrames(false);
    }

    /** Computes every mel frame whose window is complete. @param {boolean} flush pad with silence */
    runFrames(flush) {
      const N = this.fftSize, half = N / 2, hop = this.hop;
      const end = this.mixStart + this.mixLen; // absolute index after the last sample
      for (;;) {
        const center = Math.round((this.melCount + 0.5) * hop);
        const from = center - half;
        if (from + N > end && !(flush && center < this.samples)) { break; }
        const re = this.re, im = this.im, w = this.window;
        for (let i = 0; i < N; i++) {
          const idx = from + i - this.mixStart;
          re[i] = idx >= 0 && idx < this.mixLen ? this.mix[idx] * w[i] : 0;
          im[i] = 0;
        }
        this.fft.run(re, im);
        const need = (this.melCount + 1) * MEL_BINS;
        if (need > this.mel.length) { this.mel = grow(this.mel, need * 2); }
        const o = this.melCount * MEL_BINS;
        for (let b = 0; b < MEL_BINS; b++) {
          const f = this.filters[b];
          let e = 0;
          for (let k = 0; k < f.weights.length; k++) {
            const bin = f.start + k;
            e += f.weights[k] * (re[bin] * re[bin] + im[bin] * im[bin]);
          }
          const db = 10 * Math.log10(e / this.powerRef + 1e-20);
          this.mel[o + b] = Math.max(0, Math.min(255, Math.round((db - DB_FLOOR) * 255 / -DB_FLOOR)));
        }
        const LB = this.linBins, pool = this.linPool;
        if ((this.melCount + 1) * LB > this.lin.length) { this.lin = grow(this.lin, (this.melCount + 1) * LB * 2); }
        const lo = this.melCount * LB;
        for (let j = 0; j < LB; j++) {
          let e = 0;
          for (let q = 0; q < pool; q++) { const k = j * pool + q; e += re[k] * re[k] + im[k] * im[k]; }
          const db = 10 * Math.log10(e / this.powerRef + 1e-20);
          this.lin[lo + j] = Math.max(0, Math.min(255, Math.round((db - DB_FLOOR) * 255 / -DB_FLOOR)));
        }
        this.melCount++;
      }
      // Drop mix samples no future frame needs.
      const nextFrom = Math.round((this.melCount + 0.5) * hop) - half;
      const drop = Math.min(this.mixLen, Math.max(0, nextFrom - this.mixStart));
      if (drop > 0) {
        this.mix.copyWithin(0, drop, this.mixLen);
        this.mix.fill(0, this.mixLen - drop, this.mixLen);
        this.mixLen -= drop;
        this.mixStart += drop;
      }
    }

    /** New data since the last call (copies, safe to transfer). */
    takeDelta() {
      const ch = this.channels, s = this.sent;
      const d = {
        seconds: this.samples / this.sampleRate,
        peaksFrom: s.peaks, peaks: this.peaks.slice(s.peaks * ch * 3, this.bucketCount * ch * 3),
        melFrom: s.mel, mel: this.mel.slice(s.mel * MEL_BINS, this.melCount * MEL_BINS),
        lin: this.lin.slice(s.mel * this.linBins, this.melCount * this.linBins),
        loudFrom: s.loud, momentary: this.momentary.slice(s.loud, this.loudCount), shortTerm: this.shortTerm.slice(s.loud, this.loudCount),
      };
      s.peaks = this.bucketCount; s.mel = this.melCount; s.loud = this.loudCount;
      return d;
    }

    /** Flushes the partial buckets; returns the last delta and the statistics. */
    finish() {
      this.flushBucket();
      if (this.loudFill > this.loudSamples / 4) { this.flushLoudness(); }
      this.runFrames(true);
      const delta = this.takeDelta();
      return { delta, stats: this.stats() };
    }

    stats() {
      const n = Math.max(1, this.samples);
      // Integrated loudness: 400 ms blocks (75 % overlap), absolute gate -70, relative gate -10 LU.
      const blocks = [];
      for (let i = 3; i < this.subBlocks.length; i++) {
        blocks.push((this.subBlocks[i] + this.subBlocks[i - 1] + this.subBlocks[i - 2] + this.subBlocks[i - 3]) / 4);
      }
      const integrated = gatedLoudness(blocks, -10);
      // Loudness range: 3 s short-term values, absolute gate -70, relative gate -20 LU, 10th..95th percentile.
      const st = [];
      for (let i = 29; i < this.subBlocks.length; i++) {
        let s = 0;
        for (let j = i - 29; j <= i; j++) { s += this.subBlocks[j]; }
        st.push(s / 30);
      }
      let lra = null;
      const absGated = st.filter((p) => lufs(p) > -70);
      if (absGated.length) {
        const rel = lufs(absGated.reduce((a, b) => a + b, 0) / absGated.length) - 20;
        const vals = absGated.map(lufs).filter((l) => l > rel).sort((a, b) => a - b);
        if (vals.length) {
          const pct = (/** @type {number} */ p) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(p * (vals.length - 1))))];
          lra = pct(0.95) - pct(0.10);
        }
      }
      let maxMomentary = -Infinity, maxShort = -Infinity;
      for (let i = 0; i < this.loudCount; i++) {
        maxMomentary = Math.max(maxMomentary, this.momentary[i]);
        maxShort = Math.max(maxShort, this.shortTerm[i]);
      }
      const channels = [];
      for (let c = 0; c < this.channels; c++) {
        channels.push({
          name: this.names[c],
          peakDb: db(this.peak[c]),
          rmsDb: db(Math.sqrt(this.sumSq[c] / n)),
          dc: this.sum[c] / n,
          clipped: this.clipped[c],
        });
      }
      return {
        duration: this.samples / this.sampleRate,
        integrated, lra,
        maxMomentary: Number.isFinite(maxMomentary) ? maxMomentary : null,
        maxShortTerm: Number.isFinite(maxShort) ? maxShort : null,
        peakDb: Math.max(...channels.map((c) => c.peakDb)),
        channels,
      };
    }
  }

  /** @param {number[]} blocks mean-square powers @param {number} relGate LU */
  function gatedLoudness(blocks, relGate) {
    const abs = blocks.filter((p) => lufs(p) > -70);
    if (!abs.length) { return null; }
    const threshold = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) + relGate;
    const rel = abs.filter((p) => lufs(p) > threshold);
    if (!rel.length) { return null; }
    return lufs(rel.reduce((a, b) => a + b, 0) / rel.length);
  }

  /** @param {number} p */
  function lufs(p) { return p > 0 ? -0.691 + 10 * Math.log10(p) : -200; }
  /** @param {number} a */
  function db(a) { return a > 0 ? 20 * Math.log10(a) : -200; }
  /** @param {number} v */
  function q16(v) { return Math.max(-32767, Math.min(32767, Math.round((Number.isFinite(v) ? v : 0) * 32767))); }
  /** @param {number} m */
  function bitCount(m) { let n = 0; for (let x = m; x > 0; x = Math.floor(x / 2)) { n += x % 2; } return n; }
  /** @template {Int16Array | Uint8Array | Float32Array} T @param {T} a @param {number} size @returns {T} */
  function grow(a, size) {
    // @ts-ignore same constructor
    const b = new a.constructor(size);
    b.set(a);
    return b;
  }

  return { AudioAnalyzer, channelNames, hzToMel, melToHz, VERSION };
});
