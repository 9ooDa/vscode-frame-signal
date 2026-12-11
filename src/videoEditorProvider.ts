import { ChildProcess, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as v8 from 'v8';
import * as vscode from 'vscode';
import { Worker } from 'worker_threads';
import { AudioServer } from './audioServer';
import {
  AudioFormat,
  audioCacheFileFor,
  extractAudio,
  findTools,
  isPlayableAudio,
  probeAudio,
  pruneCache,
  Transcode,
  FfmpegTools,
} from './ffmpeg';
import { ExportFormat, MediaSummary, exportAudio, fileKey, probeMedia } from './media';

/** globalState key: the look settings (theme, palette, colormap, …) shared by every player. */
const PREFS_KEY = 'videoPlayer.uiPrefs';

const escapeAttr = (s: string) => s.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c]!));

const ANALYSIS_VERSION = 3; // 2: + linear STFT spectrogram; 3: no -ac remix of non-default layouts (quad)

/** Messages the webview sends to the extension. */
type FromWebview =
  | { type: 'ready' }
  | { type: 'silentAudio' }       // playback is running but no audio bytes were decoded
  | { type: 'maximize' } // toggle VS Code's maximized editor group (webviews can't go fullscreen)
  | { type: 'export'; start: number; end: number; format: ExportFormat } // save the selection as audio
  // raw PCM of frames [start, end) for the sample-level waveform (same format as the analysis)
  | { type: 'samples'; id: number; start: number; end: number; sampleRate: number; channels: number }
  | { type: 'prefs'; prefs: Record<string, unknown> } // look settings shared by every player
  | { type: 'error'; message: string };

/** Messages the extension sends to the webview. */
type ToWebview =
  // src: the video URL; fallback: the webview resource URL to use if src fails (remote: src is the forwarded server)
  | { type: 'load'; src: string; fallback?: string }
  | { type: 'checkNativeAudio' }
  | { type: 'prefs'; prefs: Record<string, unknown> } // another player changed the shared look settings
  // Play this audio (FLAC or MP3) in sync with the video. 'stream' starts at ?t= and is not seekable;
  // 'file' is the finished cache file and is seekable.
  | { type: 'audio'; mode: 'stream' | 'file'; url: string; detail?: string }
  | { type: 'status'; text: string; level?: 'info' | 'warn' }
  // ffprobe summary for the info panel (null without ffprobe); canExport: ffmpeg can save selections.
  | { type: 'mediaInfo'; info: MediaSummary | null; canExport: boolean; remote: string }
  // Waveform / spectrogram / loudness data, streamed while ffmpeg decodes (see media/analysis.js).
  | { type: 'analysis'; phase: 'header'; header: unknown }
  | { type: 'analysis'; phase: 'delta'; delta: unknown }
  | { type: 'analysis'; phase: 'done'; stats: unknown }
  | { type: 'analysis'; phase: 'none' | 'error' | 'disabled' | 'unavailable'; message?: string }
  | { type: 'samples'; id: number; channels: number; data?: Float32Array; error?: string }; // interleaved f32

interface InFlight { job: Transcode; users: number; }

/** " on the remote host (ssh-remote)" when running remotely, so messages say where to install ffmpeg. */
function onHost(): string {
  return vscode.env.remoteName ? ` on the remote host (${vscode.env.remoteName})` : '';
}

export class VideoEditorProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'videoPlayer.player';

  private readonly inFlight = new Map<string, InFlight>();
  private externalOrigin?: Promise<string>;
  private tools?: { key: string; promise: Promise<FfmpegTools | undefined> };
  /** Cache files open in an editor right now (never pruned). */
  private readonly inUse = new Map<string, number>();
  /** Open players, so a theme change in one reaches the others. */
  private readonly webviews = new Set<vscode.Webview>();

  constructor(private readonly context: vscode.ExtensionContext, private readonly server: AudioServer) {}

  /** Extracted audio files (FLAC or MP3). */
  get cacheDir(): string {
    return path.join(this.context.globalStorageUri.fsPath, 'audio');
  }

  private notifiedMissingAudio = false;

  /** Waveform / spectrogram / loudness results. */
  get analysisDir(): string {
    return path.join(this.context.globalStorageUri.fsPath, 'analysis');
  }

  /** Every cache folder this extension has used, including the old full-video copies. */
  get allCacheDirs(): string[] {
    return [this.cacheDir, this.analysisDir, path.join(this.context.globalStorageUri.fsPath, 'transcodes')];
  }

  /** ffmpeg / ffprobe lookup, shared by every editor until the settings change. */
  private findTools(): Promise<FfmpegTools | undefined> {
    const cfg = vscode.workspace.getConfiguration('videoPlayer');
    const a = cfg.get('ffmpegPath', ''), b = cfg.get('ffprobePath', '');
    const key = `${a}|${b}`;
    if (!this.tools || this.tools.key !== key) {
      this.tools = { key, promise: findTools(a, b) };
      this.tools.promise.then((t) => { if (!t && this.tools?.key === key) { this.tools = undefined; } }, () => { this.tools = undefined; });
    }
    return this.tools.promise;
  }

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => { /* nothing to release */ } };
  }

  async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
    const webview = panel.webview;
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const fileDir = vscode.Uri.joinPath(document.uri, '..');

    webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaRoot, fileDir, ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri)],
    };
    webview.html = this.html(webview, mediaRoot, await this.audioOrigin(), this.context.globalState.get(PREFS_KEY, {}));
    this.webviews.add(webview);

    const post = (msg: ToWebview) => { void webview.postMessage(msg); };
    const session: Session = { disposed: false, serverIds: [], jobs: [], cacheFiles: [], workers: [] };

    panel.onDidDispose(() => {
      session.disposed = true;
      this.webviews.delete(webview);
      for (const id of session.serverIds) { this.server.unregister(id); }
      for (const w of session.workers) { void w.terminate(); }
      session.samples?.kill();
      for (const key of session.jobs) { this.release(key); }
      for (const f of session.cacheFiles) {
        const n = (this.inUse.get(f) ?? 1) - 1;
        if (n > 0) { this.inUse.set(f, n); } else { this.inUse.delete(f); }
      }
    });

    webview.onDidReceiveMessage(async (msg: FromWebview) => {
      switch (msg.type) {
        case 'ready':
          post(await this.videoSource(document.uri, webview, session));
          await Promise.all([
            this.setUpAudio(document.uri, post, session),
            this.setUpAnalysis(document.uri, post, session).catch((e) => {
              post({ type: 'analysis', phase: 'error', message: String(e?.message ?? e) });
            }),
          ]);
          break;
        case 'export':
          await this.exportSelection(document.uri, msg.start, msg.end, msg.format, post);
          break;
        case 'prefs':
          await this.context.globalState.update(PREFS_KEY, { ...this.context.globalState.get(PREFS_KEY, {}), ...msg.prefs });
          for (const w of this.webviews) { if (w !== webview) { void w.postMessage({ type: 'prefs', prefs: msg.prefs }); } }
          break;
        case 'maximize':
          await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
          break;
        case 'samples':
          await this.readSamples(document.uri, msg, post, session);
          break;
        case 'silentAudio':
          if (this.notifiedMissingAudio) { break; }
          this.notifiedMissingAudio = true;
          void vscode.window.showWarningMessage(
            "Frame & Signal: no audio was decoded. If this file has an unsupported audio track (such as AAC), install FFmpeg and ffprobe" +
            onHost() + ' or configure "videoPlayer.ffmpegPath", then reopen the video.',
            'Open Settings',
          ).then((choice) => {
            if (choice) { void vscode.commands.executeCommand('workbench.action.openSettings', 'videoPlayer.ffmpegPath'); }
          });
          break;
        case 'error':
          post({ type: 'status', text: `Playback error: ${msg.message}`, level: 'warn' });
          break;
      }
    });
  }

  /**
   * On a remote host VS Code's webview resource loader is slow for big media (every request is relayed
   * through the extension host connection). Serve the video from the local server instead, through the
   * same forwarded port as the audio; the webview falls back to the resource URL if that fails.
   */
  private async videoSource(uri: vscode.Uri, webview: vscode.Webview, session: Session): Promise<ToWebview> {
    const resource = webview.asWebviewUri(uri).toString();
    const viaServer = uri.scheme === 'file' && (!!vscode.env.remoteName || process.env.VIDEO_PLAYER_SERVE_VIDEO === '1')
      && vscode.workspace.getConfiguration('videoPlayer').get('serveVideo', true);
    if (!viaServer) { return { type: 'load', src: resource }; }
    try {
      const { id } = await this.server.register({ file: uri.fsPath, video: true });
      session.serverIds.push(id);
      return { type: 'load', src: `${await this.audioOrigin()}/${id}/video`, fallback: resource };
    } catch {
      return { type: 'load', src: resource };
    }
  }

  /**
   * If VS Code cannot play the audio codec, serve the audio next to the video (lossless FLAC with
   * every channel by default, or a stereo MP3): a live ffmpeg stream right away, then the cached
   * file once it is extracted.
   */
  private async setUpAudio(uri: vscode.Uri, post: (m: ToWebview) => void, session: Session): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('videoPlayer');
    const mode = cfg.get<'auto' | 'ask' | 'off'>('transcode', 'auto');
    if (mode === 'off') { return; }
    const format = cfg.get<AudioFormat>('audioFormat', 'flac');

    if (uri.scheme !== 'file') { return; }
    const tools = await this.findTools();
    if (session.disposed) { return; }
    if (!tools) { post({ type: 'checkNativeAudio' }); return; }

    const file = uri.fsPath;
    let info;
    try {
      info = await probeAudio(tools.ffprobe, file);
    } catch (e) {
      console.warn('[video-player] ffprobe failed', e);
      post({ type: 'status', text: 'Could not inspect the audio with ffprobe. Check the ffprobe path and reopen the video.', level: 'warn' });
      return;
    }
    if (info === null || isPlayableAudio(info.codec)) { return; }
    const codec = info.codec;

    const cached = audioCacheFileFor(this.cacheDir, file, format);
    const hasCache = fs.existsSync(cached);
    if (!hasCache && mode === 'ask') {
      const choice = await vscode.window.showInformationMessage(
        `Frame & Signal: the audio is ${codec}, which VS Code cannot play. Play it through ffmpeg?`, 'Play with sound');
      if (choice !== 'Play with sound') { return; }
    }
    if (session.disposed) { return; }

    const encode = { format, channels: info.channels, mp3Bitrate: cfg.get('mp3Bitrate', '192k') };
    const { id } = await this.server.register({ file, ffmpeg: tools.ffmpeg, encode });
    const detail = `${codec} → ${format === 'flac' ? `FLAC 24-bit, ${Math.min(8, info.channels)} ch (lossless)` : `MP3 ${encode.mp3Bitrate} stereo`}`;
    const base = `${await this.audioOrigin()}/${id}`;
    session.serverIds.push(id);
    session.cacheFiles.push(cached);
    this.inUse.set(cached, (this.inUse.get(cached) ?? 0) + 1);

    if (hasCache) {
      const now = new Date();
      fs.promises.utimes(cached, now, now).catch(() => { /* only for least-recently-used pruning */ });
      this.server.setCached(id, cached);
      post({ type: 'audio', mode: 'file', url: `${base}/file`, detail });
      return;
    }

    post({ type: 'audio', mode: 'stream', url: `${base}/stream`, detail });
    const what = format === 'flac' ? `lossless, ${info.channels} ch` : 'MP3 stereo';
    post({ type: 'status', text: `Playing ${codec} audio through ffmpeg (${what}).` });

    try {
      session.jobs.push(cached);
      await this.acquire(cached, () => extractAudio(tools.ffmpeg, file, cached, encode));
    } catch (e) {
      // The live stream keeps working; only seeking stays slower.
      if (!session.disposed) { console.warn('[video-player] audio extraction failed', e); }
      return;
    }
    if (!session.disposed) {
      this.server.setCached(id, cached);
      post({ type: 'audio', mode: 'file', url: `${base}/file`, detail });
    }
    const limitMB = cfg.get('cacheSizeLimitMB', 4096);
    if (limitMB > 0) { void pruneCache(this.cacheDir, limitMB * 1024 * 1024, new Set(this.inUse.keys())); }
  }

  /**
   * The audio server's origin as the webview must address it. Locally that is the server itself.
   * When the extension runs on a remote host (SSH, WSL, container), the server listens there, so
   * asExternalUri forwards the port over VS Code's remote connection and returns the local end.
   * (webview portMapping would be the other way, but its remote tunnel is broken in VS Code 1.147.)
   */
  private audioOrigin(): Promise<string> {
    if (!this.externalOrigin) {
      this.externalOrigin = (async () => {
        const origin = await this.server.origin();
        if (!vscode.env.remoteName) { return origin; }
        try {
          const ext = await vscode.env.asExternalUri(vscode.Uri.parse(origin));
          return ext.toString(true).replace(/\/+$/, '');
        } catch (e) {
          console.warn('[video-player] could not forward the audio server port', e);
          return origin;
        }
      })();
      this.externalOrigin.catch(() => { this.externalOrigin = undefined; });
    }
    return this.externalOrigin;
  }

  /**
   * Media info and the waveform / spectrogram / loudness analysis. With ffmpeg the host decodes in a
   * worker thread and streams results.
   */
  private async setUpAnalysis(uri: vscode.Uri, post: (m: ToWebview) => void, session: Session): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('videoPlayer');
    const remote = vscode.env.remoteName ?? '';
    const tools = uri.scheme === 'file' ? await this.findTools() : undefined;
    const enabled = cfg.get('analysis', true);

    if (!tools) {
      post({ type: 'mediaInfo', info: null, canExport: false, remote });
      const message = uri.scheme === 'file'
        ? 'Install FFmpeg and ffprobe' + onHost() + ' for waveform, spectrogram and export. Then reopen the video.'
        : 'Audio analysis requires a file on the extension host.';
      post({ type: 'analysis', phase: enabled ? 'unavailable' : 'disabled', message });
      return;
    }

    const file = uri.fsPath;
    const info = await probeMedia(tools.ffprobe, file).catch(() => null);
    if (session.disposed) { return; }
    post({ type: 'mediaInfo', info, canExport: !!info?.audio, remote });
    if (!enabled) { post({ type: 'analysis', phase: 'disabled' }); return; }
    if (!info?.audio) { post({ type: 'analysis', phase: 'none' }); return; }

    const cacheFile = path.join(this.analysisDir, `${fileKey(file)}.v${ANALYSIS_VERSION}.bin`);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const full = v8.deserialize(await fs.promises.readFile(cacheFile)) as any;
      const now = new Date();
      fs.promises.utimes(cacheFile, now, now).catch(() => { /* LRU only */ });
      post({ type: 'analysis', phase: 'header', header: full.header });
      post({ type: 'analysis', phase: 'delta', delta: {
        seconds: full.header.duration, peaksFrom: 0, peaks: full.peaks, melFrom: 0, mel: full.mel, lin: full.lin,
        loudFrom: 0, momentary: full.momentary, shortTerm: full.shortTerm,
      } });
      post({ type: 'analysis', phase: 'done', stats: full.stats });
      return;
    } catch { /* not cached yet */ }

    const a = info.audio;
    const worker = new Worker(path.join(__dirname, 'analysisWorker.js'), {
      workerData: {
        analysisJs: path.join(this.context.extensionPath, 'media', 'analysis.js'),
        ffmpeg: tools.ffmpeg, file,
        sampleRate: a.sampleRate || 48000, channels: a.channels || 2, layout: a.layoutMask,
        duration: info.duration || 60,
      },
    });
    session.workers.push(worker);
    await new Promise<void>((resolve) => {
      worker.on('message', (m) => {
        if (session.disposed) { return; }
        if (m.type === 'header') { post({ type: 'analysis', phase: 'header', header: m.header }); }
        else if (m.type === 'delta') { post({ type: 'analysis', phase: 'delta', delta: m.delta }); }
        else if (m.type === 'error') { post({ type: 'analysis', phase: 'error', message: m.message }); }
        else if (m.type === 'done') {
          post({ type: 'analysis', phase: 'done', stats: m.stats });
          void this.saveAnalysis(cacheFile, m.full);
          void worker.terminate();
        }
      });
      worker.on('error', (e) => { if (!session.disposed) { post({ type: 'analysis', phase: 'error', message: String(e) }); } resolve(); });
      worker.on('exit', () => resolve());
    });
  }

  private async saveAnalysis(file: string, full: unknown): Promise<void> {
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.part`;
      await fs.promises.writeFile(tmp, v8.serialize(full));
      await fs.promises.rename(tmp, file);
      await pruneCache(this.analysisDir, 512 * 1024 * 1024, new Set([file]));
    } catch (e) {
      console.warn('[video-player] could not cache the analysis', e);
    }
  }

  /** Saves [start, end] of the first audio track as 24-bit WAV or FLAC. */
  private async exportSelection(uri: vscode.Uri, start: number, end: number, format: ExportFormat,
    post: (m: ToWebview) => void): Promise<void> {
    const tools = uri.scheme === 'file' ? await this.findTools() : undefined;
    if (!tools) { post({ type: 'status', text: 'Exporting needs ffmpeg.', level: 'warn' }); return; }
    const stamp = (t: number) => {
      const m = Math.floor(t / 60), s = t - m * 60;
      return `${m}m${s.toFixed(2).padStart(5, '0').replace('.', 's')}`;
    };
    const base = path.basename(uri.fsPath, path.extname(uri.fsPath));
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(uri, '..', `${base}_${stamp(start)}-${stamp(end)}.${format}`),
      filters: format === 'wav' ? { 'WAV audio': ['wav'] } : { 'FLAC audio': ['flac'] },
      saveLabel: 'Export audio',
    });
    if (!target) { return; }
    post({ type: 'status', text: `Exporting ${(end - start).toFixed(2)} s of audio...` });
    try {
      await exportAudio(tools.ffmpeg, uri.fsPath, target.fsPath, start, end, format);
      post({ type: 'status', text: `Saved ${path.basename(target.fsPath)}` });
    } catch (e) {
      post({ type: 'status', text: `Export failed: ${(e as Error).message}`, level: 'warn' });
    }
  }

  /**
   * Decodes frames [start, end) of the first audio track as interleaved f32 for the sample-level
   * waveform. Same ffmpeg conversion as the analysis worker; an input -ss seek is sample-exact
   * against a full decode (checked for AAC, AC-3, ALAC and MP3). A newer request cancels this one.
   */
  private async readSamples(uri: vscode.Uri, msg: Extract<FromWebview, { type: 'samples' }>,
    post: (m: ToWebview) => void, session: Session): Promise<void> {
    const ch = Math.max(1, Math.min(8, Math.floor(msg.channels) || 1));
    const sr = Math.floor(msg.sampleRate);
    const start = Math.max(0, Math.floor(msg.start));
    const frames = Math.min(1 << 21, Math.max(0, Math.floor(msg.end) - start));
    const fail = (error: string) => { if (!session.disposed) { post({ type: 'samples', id: msg.id, channels: ch, error }); } };
    const tools = uri.scheme === 'file' ? await this.findTools() : undefined;
    if (!tools) { fail('ffmpeg is not available'); return; }
    if (!(sr > 0) || !frames) { fail('bad sample range'); return; }
    session.samples?.kill();
    const want = frames * ch * 4;
    const args = ['-v', 'error', '-ss', (start / sr).toFixed(9), '-i', uri.fsPath, '-t', ((frames + 64) / sr).toFixed(9),
      // same channel handling as the analysis: native layout, downmix only above 8 (ch is then 8)
      '-map', '0:a:0', '-vn', ...(ch >= 8 ? ['-ac', '8'] : []), '-ar', String(sr), '-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1'];
    const p = spawn(tools.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    session.samples = p;
    const chunks: Buffer[] = [];
    let got = 0, stderr = '';
    p.stdout!.on('data', (d: Buffer) => {
      if (got >= want) { return; }
      chunks.push(d);
      got += d.length;
      if (got >= want) { p.kill(); }
    });
    p.stderr!.on('data', (d) => { stderr = (stderr + d).slice(-500); });
    const ok = await new Promise<boolean>((resolve) => {
      p.on('error', (e) => { stderr = String(e); resolve(false); });
      p.on('close', (code, signal) => resolve(code === 0 || got >= want || (signal !== null && session.samples === p)));
    });
    const superseded = session.samples !== p;
    if (!superseded) { session.samples = undefined; }
    if (session.disposed || superseded) { return; }
    if (!ok && !got) { fail(stderr.trim() || 'ffmpeg failed'); return; }
    const buf = Buffer.concat(chunks);
    const bytes = Math.min(want, buf.length - (buf.length % (ch * 4)));
    // copy into a fresh, aligned buffer (Buffer pools are shared and may be unaligned for f32)
    const data = new Float32Array(bytes / 4);
    new Uint8Array(data.buffer).set(buf.subarray(0, bytes));
    post({ type: 'samples', id: msg.id, channels: ch, data });
  }

  /** Shares one ffmpeg run between editors that open the same file. */
  private acquire(key: string, start: () => Transcode): Promise<string> {
    let entry = this.inFlight.get(key);
    if (!entry) {
      const job = start();
      entry = { job, users: 0 };
      this.inFlight.set(key, entry);
      const done = () => { if (this.inFlight.get(key)?.job === job) { this.inFlight.delete(key); } };
      job.promise.then(done, done);
    }
    entry.users++;
    return entry.job.promise;
  }

  /** Called when an editor closes; cancels ffmpeg once no editor needs the result. */
  private release(key: string): void {
    const entry = this.inFlight.get(key);
    if (entry && --entry.users <= 0) {
      entry.job.cancel();
      this.inFlight.delete(key);
    }
  }

  private html(webview: vscode.Webview, mediaRoot: vscode.Uri, audioOrigin: string, prefs: unknown): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, name)).toString();
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data:`,
      `media-src ${webview.cspSource} ${audioOrigin} blob:`,
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      `worker-src ${webview.cspSource} blob:`,
      `connect-src ${webview.cspSource} ${audioOrigin}`,
    ].join('; ');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('player.css')}">
</head>
<body data-prefs="${escapeAttr(JSON.stringify(prefs ?? {}))}">
  <div id="app">
    <div id="stage">
      <video id="video" preload="metadata" playsinline></video>
      <div id="status" hidden></div>
    </div>
  </div>
  <script nonce="${nonce}" src="${asset('analysis.js')}"></script>
  <script nonce="${nonce}" src="${asset('player.js')}"></script>
  <script nonce="${nonce}" src="${asset('audioGraph.js')}"></script>
  <script nonce="${nonce}" src="${asset('palettes.js')}"></script>
  <script nonce="${nonce}" src="${asset('ui.js')}"></script>
</body>
</html>`;
  }
}

interface Session {
  disposed: boolean;
  serverIds: string[];
  jobs: string[];
  workers: Worker[];
  cacheFiles: string[];
  samples?: ChildProcess; // the running raw-sample read (one at a time; a newer request replaces it)
}
