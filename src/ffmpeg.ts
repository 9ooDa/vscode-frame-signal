import { spawn, ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Audio codecs the VS Code webview can actually decode.
 * AAC, Opus-in-MP4, AC-3 and ALAC play silently (see microsoft/vscode#167685),
 * so anything not listed here is converted to MP3.
 */
const PLAYABLE_AUDIO = new Set(['mp3', 'flac', 'vorbis']);

export function isPlayableAudio(codec: string): boolean {
  return PLAYABLE_AUDIO.has(codec) || codec.startsWith('pcm_');
}

export interface FfmpegTools {
  ffmpeg: string;
  ffprobe: string;
}

/** Runs `<bin> -version` to check that the binary exists and starts. */
export function canRun(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const p = spawn(bin, ['-version'], { windowsHide: true });
      p.on('error', () => resolve(false));
      p.on('close', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}

/**
 * Places ffmpeg is often installed but not on the PATH the VS Code server sees (it does not read
 * ~/.bashrc, so conda environments, ~/.local/bin, module systems and the like are missed).
 */
function wellKnownDirs(): string[] {
  if (process.platform === 'win32') { return []; }
  const home = os.homedir();
  const dirs = [path.join(home, 'bin'), path.join(home, '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/opt/homebrew/bin',
    '/snap/bin', '/opt/conda/bin'];
  if (process.env.CONDA_PREFIX) { dirs.unshift(path.join(process.env.CONDA_PREFIX, 'bin')); }
  for (const base of ['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge', '.conda', 'conda']) {
    const root = path.join(home, base);
    dirs.push(path.join(root, 'bin'));
    try {
      for (const env of fs.readdirSync(path.join(root, 'envs'))) { dirs.push(path.join(root, 'envs', env, 'bin')); }
    } catch { /* no envs */ }
  }
  return dirs;
}

/**
 * Finds a working ffmpeg + ffprobe pair: the settings first, then `extraDirs` (the copy this
 * extension downloads), the PATH, and well-known install folders. ffprobe is looked for next to
 * the ffmpeg that was found. Returns undefined when no pair works.
 */
export async function findTools(ffmpegSetting: string, ffprobeSetting: string, extraDirs: string[] = []): Promise<FfmpegTools | undefined> {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const inDirs = (dirs: string[]) => dirs.map((d) => path.join(d, 'ffmpeg' + ext)).filter((f) => fs.existsSync(f));
  const ffmpegCandidates = [...new Set([ffmpegSetting, ...inDirs(extraDirs), 'ffmpeg', ...inDirs(wellKnownDirs())].filter(Boolean))];
  for (const ffmpeg of ffmpegCandidates) {
    if (!(await canRun(ffmpeg))) { continue; }
    const probes = [ffprobeSetting];
    if (path.isAbsolute(ffmpeg)) { probes.push(path.join(path.dirname(ffmpeg), 'ffprobe' + ext)); }
    probes.push('ffprobe');
    for (const c of probes.filter(Boolean)) {
      if (await canRun(c)) { return { ffmpeg, ffprobe: c }; }
    }
  }
  return undefined;
}

function run(bin: string, args: string[], onSpawn?: (p: ChildProcess) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    onSpawn?.(p);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code, signal) => {
      if (code === 0) { resolve(out); }
      else { reject(new Error(`${path.basename(bin)} exited with ${code ?? signal}: ${err.slice(-500)}`)); }
    });
  });
}

export interface AudioInfo {
  codec: string;
  channels: number;
}

/** Codec and channel count of the first audio stream, or null when there is no audio. */
export async function probeAudio(ffprobe: string, file: string): Promise<AudioInfo | null> {
  const out = await run(ffprobe, [
    '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name,channels',
    '-of', 'default=noprint_wrappers=1',
    file,
  ]);
  const codec = /codec_name=(\S+)/.exec(out)?.[1];
  if (!codec) { return null; }
  return { codec, channels: Number(/channels=(\d+)/.exec(out)?.[1] ?? 2) };
}

/**
 * flac: lossless 24-bit, keeps every channel (FLAC stores up to 7.1; more is folded to 7.1).
 * mp3:  small, stereo downmix.
 */
export type AudioFormat = 'flac' | 'mp3';
export const AUDIO_MIME: Record<AudioFormat, string> = { flac: 'audio/flac', mp3: 'audio/mpeg' };

export interface EncodeOptions {
  format: AudioFormat;
  /** Source channel count, from probeAudio. */
  channels: number;
  /** MP3 only. */
  mp3Bitrate: string;
}

/** Cache file for the extracted audio, keyed by the source path, size, modification time and format. */
export function audioCacheFileFor(cacheDir: string, file: string, format: AudioFormat): string {
  const st = fs.statSync(file);
  const key = crypto
    .createHash('sha1')
    .update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}`)
    .digest('hex');
  return path.join(cacheDir, `${key}.${format}`);
}

/** Encoder arguments shared by the stream and the cached file, so both sound the same. */
function encodeArgs(o: EncodeOptions): string[] {
  const input = ['-vn', '-map', '0:a:0'];
  if (o.format === 'mp3') {
    return [...input, '-c:a', 'libmp3lame', '-b:a', o.mp3Bitrate, '-ac', '2', '-ar', '48000', '-f', 'mp3'];
  }
  // Decoded audio is float or up to 24-bit integer, so 24-bit FLAC keeps it exactly.
  // asetnsamples: after -ss the first decoded frame can be a few samples long, which the FLAC
  // encoder rejects ("invalid block size"); re-chunk into fixed blocks (no padding, still lossless).
  return [...input, '-af', 'asetnsamples=n=4096:p=0', '-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-compression_level', '5',
    ...(o.channels > 8 ? ['-ac', '8'] : []), '-f', 'flac'];
}

export interface Transcode {
  promise: Promise<string>;
  cancel(): void;
}

/**
 * Extracts only the first audio stream (no video copy, so the cache stays small).
 * Writes to a temp file first, so a cancelled run never leaves a broken cache entry.
 */
export function extractAudio(ffmpeg: string, input: string, output: string, o: EncodeOptions): Transcode {
  let child: ChildProcess | undefined;
  let cancelled = false;
  const tmp = `${output}.${process.pid}.${Date.now()}.part`;

  const promise = (async () => {
    await fs.promises.mkdir(path.dirname(output), { recursive: true });
    try {
      await run(ffmpeg, ['-y', '-v', 'error', '-i', input, ...encodeArgs(o), tmp],
        (p) => { child = p; if (cancelled) { p.kill(); } });
      if (cancelled) { throw new Error('cancelled'); }
      await fs.promises.rename(tmp, output);
      return output;
    } catch (e) {
      await fs.promises.rm(tmp, { force: true });
      throw e;
    }
  })();

  return {
    promise,
    cancel() { cancelled = true; child?.kill(); },
  };
}

/**
 * Starts ffmpeg decoding the audio from `startSec` and writing it to stdout,
 * so playback can begin before the whole file is converted.
 */
export function spawnAudioStream(ffmpeg: string, input: string, startSec: number, o: EncodeOptions): ChildProcess {
  return spawn(ffmpeg, ['-v', 'error', '-ss', startSec.toFixed(3), '-i', input, ...encodeArgs(o), 'pipe:1'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
}

/**
 * Deletes the least recently used cache files until the folder fits in limitBytes.
 * Files in `keep` (in use right now) are never deleted.
 */
export async function pruneCache(dir: string, limitBytes: number, keep: Set<string>): Promise<void> {
  let names: string[];
  try { names = await fs.promises.readdir(dir); } catch { return; }
  const files = [];
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const st = await fs.promises.stat(full);
      if (st.isFile()) { files.push({ full, size: st.size, used: Math.max(st.atimeMs, st.mtimeMs) }); }
    } catch { /* deleted meanwhile */ }
  }
  let total = files.reduce((n, f) => n + f.size, 0);
  files.sort((a, b) => a.used - b.used);
  for (const f of files) {
    if (total <= limitBytes) { break; }
    if (keep.has(f.full) || f.full.endsWith('.part')) { continue; }
    try { await fs.promises.rm(f.full, { force: true }); total -= f.size; } catch { /* in use */ }
  }
}
