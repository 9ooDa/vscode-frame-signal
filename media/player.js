// @ts-check
// Webview side of the player. Talks to src/videoEditorProvider.ts via postMessage.
//
// When the video's own audio cannot be decoded (AAC etc.), the extension serves the audio
// as MP3 and this script plays it in a hidden <audio> element kept in sync with <video>:
//   - play / pause / rate / volume follow the video
//   - seeking: 'file' mode seeks the audio; 'stream' mode restarts ffmpeg at the new time
//   - small drift is corrected by nudging the audio playbackRate, large drift by seeking
(function () {
  // @ts-ignore acquireVsCodeApi is injected by VS Code
  const vscode = acquireVsCodeApi();
  const video = /** @type {HTMLVideoElement} */ (document.getElementById('video'));
  const statusEl = /** @type {HTMLElement} */ (document.getElementById('status'));

  const SYNC_INTERVAL_MS = 200;
  const DRIFT_OK = 0.02;        // seconds of drift we ignore
  const DRIFT_HARD = 0.3;       // above this, seek instead of nudging
  const MAX_NUDGE = 0.05;       // max ±5% speed change while catching up
  const READY_TIMEOUT_MS = 4000;

  let currentSrc = '';
  let fallbackSrc = ''; // VS Code resource URL when currentSrc is the forwarded media server
  let watchForSilence = false;
  let statusTimer = 0;

  /**
   * Active external audio, or null when the video's own audio is used.
   * @type {{ mode: 'stream' | 'file', url: string, offset: number } | null}
   */
  let sync = null;
  const audio = new Audio();
  audio.preload = 'auto';
  // CORS mode so the audio can be routed through WebAudio (meters, gain); the audio server allows it.
  audio.crossOrigin = 'anonymous';
  video.crossOrigin = 'anonymous';
  let corsRetried = false;

  /**
   * How the sound is produced, for the info panel.
   * @type {{ kind: 'native' | 'ffmpeg-stream' | 'ffmpeg-file', detail: string }}
   */
  let path = { kind: 'native', detail: '' };
  /** @param {typeof path} p */
  function setPath(p) {
    path = p;
    window.dispatchEvent(new CustomEvent('vp:path', { detail: p }));
  }
  /** True while we pause the video ourselves to wait for the audio; its events are ignored. */
  let holding = false;

  // ---------------------------------------------------------------- status

  /** @param {string} text @param {'info'|'warn'} [level] */
  function showStatus(text, level = 'info') {
    statusEl.textContent = text;
    statusEl.className = level;
    statusEl.hidden = false;
    clearTimeout(statusTimer);
    if (level === 'info') {
      statusTimer = setTimeout(() => { statusEl.hidden = true; }, 4000);
    }
  }

  // ---------------------------------------------------------------- external audio

  function isPlaying() {
    return !video.paused && !video.ended;
  }

  function mirrorVolume() {
    audio.volume = video.volume;
    audio.muted = video.muted;
  }

  /** @param {'stream' | 'file'} mode @param {string} url */
  function attachAudio(mode, url) {
    sync = { mode, url, offset: 0 };
    setPath({ kind: mode === 'file' ? 'ffmpeg-file' : 'ffmpeg-stream', detail: path.detail });
    mirrorVolume();
    if (mode === 'file') { loadFile(); } else { restartStream(); }
  }

  /** Switches to the seekable cache file at the video's current position. */
  function loadFile() {
    if (!sync) { return; }
    sync.offset = 0;
    audio.src = sync.url;
    audio.addEventListener('loadedmetadata', () => {
      audio.currentTime = video.currentTime;
      audio.playbackRate = video.playbackRate;
      if (isPlaying() && !holding) { audio.play().catch(() => {}); }
    }, { once: true });
  }

  /** Asks ffmpeg for a new stream starting at the video's current time. */
  function restartStream() {
    if (!sync) { return; }
    const t = video.currentTime;
    sync.offset = t;
    audio.src = `${sync.url}?t=${t.toFixed(3)}`;
    if (isPlaying()) { void holdUntilAudioReady(); }
  }

  /**
   * Pauses the video until the audio can play, so both start together.
   * @param {'canplay' | 'seeked'} readyEvent  'seeked' after moving audio.currentTime
   */
  async function holdUntilAudioReady(readyEvent = 'canplay') {
    if (holding) { return; }
    holding = true;
    video.pause();
    await new Promise((resolve) => {
      const ready = readyEvent === 'seeked'
        ? !audio.seeking
        : audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
      if (ready) { resolve(undefined); return; }
      const done = () => { clearTimeout(timer); audio.removeEventListener(readyEvent, done); resolve(undefined); };
      const timer = setTimeout(done, READY_TIMEOUT_MS);
      audio.addEventListener(readyEvent, done);
    });
    holding = false;
    audio.playbackRate = video.playbackRate;
    video.play().catch(() => {}); // the 'play' handler starts the audio
  }

  function onVideoPlay() {
    if (!sync || holding) { return; }
    if (audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
      void holdUntilAudioReady();
      return;
    }
    audio.playbackRate = video.playbackRate;
    audio.play().catch(() => {});
  }

  function onVideoPause() {
    if (!sync || holding) { return; }
    audio.pause();
  }

  function onVideoSeeked() {
    if (!sync) { return; }
    if (sync.mode === 'file') {
      audio.currentTime = video.currentTime;
      if (isPlaying()) { void holdUntilAudioReady('seeked'); }
    } else {
      restartStream();
    }
  }

  /** Runs every SYNC_INTERVAL_MS while playing; keeps audio time == video time - offset. */
  function correctDrift() {
    if (!sync || holding || !isPlaying() || video.seeking) { return; }
    if (audio.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) { return; }
    if (audio.paused) { audio.play().catch(() => {}); return; }

    const rate = video.playbackRate;
    const target = video.currentTime - sync.offset;
    const drift = audio.currentTime - target; // > 0: audio is ahead

    if (Math.abs(drift) > DRIFT_HARD) {
      if (sync.mode === 'file') {
        audio.currentTime = video.currentTime;
        audio.playbackRate = rate;
      } else {
        restartStream();
      }
      return;
    }
    if (Math.abs(drift) > DRIFT_OK) {
      const nudge = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, drift));
      audio.playbackRate = rate * (1 - nudge);
    } else if (audio.playbackRate !== rate) {
      audio.playbackRate = rate;
    }
  }

  video.addEventListener('play', onVideoPlay);
  video.addEventListener('pause', onVideoPause);
  video.addEventListener('ended', () => audio.pause());
  video.addEventListener('waiting', () => { if (sync && !holding) { audio.pause(); } });
  video.addEventListener('playing', () => { if (sync && !holding && audio.paused) { onVideoPlay(); } });
  video.addEventListener('seeked', onVideoSeeked);
  video.addEventListener('ratechange', () => { if (sync) { audio.playbackRate = video.playbackRate; } });
  video.addEventListener('volumechange', () => { if (sync) { mirrorVolume(); } });
  audio.addEventListener('error', () => {
    if (sync) { showStatus('External audio failed to load.', 'warn'); }
  });
  setInterval(correctDrift, SYNC_INTERVAL_MS);

  // Read-only hook for debugging sync from DevTools (and the headless test).
  // @ts-ignore
  window.__videoPlayer = { audio, video, get sync() { return sync && { ...sync }; }, get holding() { return holding; } };
  // Shared with ui.js (acquireVsCodeApi can only be called once per webview).
  // @ts-ignore
  window.VideoPlayerCore = {
    vscode, video, audio, showStatus,
    get sync() { return sync && { ...sync }; },
    get holding() { return holding; },
    get path() { return { ...path }; },
    get src() { return currentSrc; },
  };

  /**
   * Check native audio playback when FFmpeg is missing.
   * Chromium reports canPlayType('...mp4a.40.2') as "probably" even when it cannot
   * decode AAC, and it fires no error. The reliable signal is that no audio bytes
   * get decoded while the picture keeps playing.
   */
  function checkSilence() {
    if (!watchForSilence || video.paused || video.currentTime < 1.5) { return; }
    // @ts-ignore non-standard Chromium property
    const decoded = video.webkitAudioDecodedByteCount;
    watchForSilence = false;
    if (typeof decoded === 'number' && decoded === 0) {
      showStatus('No audio was decoded. If the file has an unsupported audio track (such as AAC), install FFmpeg and ffprobe.', 'warn');
      vscode.postMessage({ type: 'silentAudio' });
    }
  }

  video.addEventListener('timeupdate', checkSilence);
  video.addEventListener('error', () => {
    const err = video.error;
    // The forwarded media server (remote hosts) failed: use VS Code's resource URL instead.
    if (fallbackSrc && currentSrc !== fallbackSrc) {
      const t = video.currentTime;
      currentSrc = fallbackSrc;
      video.src = currentSrc;
      if (t) { video.currentTime = t; }
      return;
    }
    // A resource server without CORS: play the video without it (its audio then bypasses WebAudio).
    if (video.crossOrigin && !corsRetried && currentSrc) {
      corsRetried = true;
      video.removeAttribute('crossorigin');
      window.dispatchEvent(new CustomEvent('vp:nocors', { detail: video }));
      const t = video.currentTime;
      video.src = currentSrc;
      video.currentTime = t;
      return;
    }
    vscode.postMessage({ type: 'error', message: err ? `code ${err.code} ${err.message}` : 'unknown' });
  });

  // ---------------------------------------------------------------- messages

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'load':
        currentSrc = msg.src;
        fallbackSrc = msg.fallback || '';
        video.src = msg.src;
        break;
      case 'audio':
        watchForSilence = false;
        if (msg.detail) { path.detail = msg.detail; }
        attachAudio(msg.mode, msg.url);
        break;
      case 'checkNativeAudio':
        watchForSilence = true;
        checkSilence();
        break;
      case 'status':
        showStatus(msg.text, msg.level);
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
