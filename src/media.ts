import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** What the info panel shows, from ffprobe. */
export interface MediaSummary {
  container: string;
  containerLong: string;
  size: number;
  duration: number;
  bitRate: number;
  video?: {
    codec: string; codecLong: string; profile: string; width: number; height: number; fps: number;
    pixFmt: string; bitRate: number; bitDepth: number; colorSpace: string;
  };
  audio?: {
    codec: string; codecLong: string; profile: string; sampleRate: number; channels: number; layout: string;
    layoutMask: number; sampleFmt: string; bitsPerSample: number; bitRate: number; language: string;
  };
  audioTracks: number;
  subtitleTracks: number;
  tags: Record<string, string>;
}

/** FFmpeg channel layout names → AV_CH_* masks (channel order of decoded audio). */
const LAYOUTS: Record<string, number> = {
  mono: 0x4, stereo: 0x3, '2.1': 0xb, '3.0': 0x7, '3.0(back)': 0x103, '4.0': 0x107, quad: 0x33,
  'quad(side)': 0x603, '3.1': 0xf, '5.0': 0x37, '5.0(side)': 0x607, '4.1': 0x10f, '5.1': 0x3f,
  '5.1(side)': 0x60f, '6.0': 0x707, '6.1': 0x70f, '7.0': 0x637, '7.1': 0x63f, '7.1(wide)': 0xff,
  '7.1(wide-side)': 0x6cf, hexagonal: 0x137, octagonal: 0x737,
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function rate(r: string | undefined): number {
  if (!r) { return 0; }
  const [a, b] = r.split('/').map(Number);
  return b ? a / b : num(a);
}

/** Runs ffprobe and summarizes the container, the first video stream and the first audio stream. */
export function probeMedia(ffprobe: string, file: string): Promise<MediaSummary> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) { reject(new Error(`ffprobe exited with ${code}: ${err.slice(-300)}`)); return; }
      try { resolve(summarize(JSON.parse(out))); } catch (e) { reject(e); }
    });
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function summarize(j: any): MediaSummary {
  const f = j.format ?? {};
  const streams: any[] = j.streams ?? []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  const tags: Record<string, string> = {};
  for (const [k, val] of Object.entries(f.tags ?? {})) {
    if (typeof val === 'string' && val.length < 200) { tags[k] = val; }
  }
  const s: MediaSummary = {
    container: f.format_name ?? '',
    containerLong: f.format_long_name ?? '',
    size: num(f.size),
    duration: num(f.duration),
    bitRate: num(f.bit_rate),
    audioTracks: streams.filter((x) => x.codec_type === 'audio').length,
    subtitleTracks: streams.filter((x) => x.codec_type === 'subtitle').length,
    tags,
  };
  if (v) {
    s.video = {
      codec: v.codec_name ?? '', codecLong: v.codec_long_name ?? '', profile: v.profile ?? '',
      width: num(v.width), height: num(v.height), fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate),
      pixFmt: v.pix_fmt ?? '', bitRate: num(v.bit_rate), bitDepth: num(v.bits_per_raw_sample),
      colorSpace: [v.color_primaries, v.color_transfer].filter((x) => x && x !== 'unknown').join(' / '),
    };
  }
  if (a) {
    const layout: string = a.channel_layout ?? '';
    s.audio = {
      codec: a.codec_name ?? '', codecLong: a.codec_long_name ?? '', profile: a.profile ?? '',
      sampleRate: num(a.sample_rate), channels: num(a.channels), layout,
      layoutMask: LAYOUTS[layout] ?? 0, sampleFmt: a.sample_fmt ?? '',
      bitsPerSample: num(a.bits_per_raw_sample) || num(a.bits_per_sample), bitRate: num(a.bit_rate),
      language: a.tags?.language ?? '',
    };
  }
  return s;
}

/** Cache key for per-file derived data: path, size and modification time. */
export function fileKey(file: string): string {
  const st = fs.statSync(file);
  return crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}`).digest('hex');
}

export type ExportFormat = 'wav' | 'flac';

/** Writes the first audio track between start and end (seconds) at full quality. */
export function exportAudio(ffmpeg: string, input: string, output: string, start: number, end: number,
  format: ExportFormat): Promise<void> {
  const codec = format === 'wav'
    ? ['-c:a', 'pcm_s24le']
    : ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'];
  const args = ['-v', 'error', '-y', '-ss', start.toFixed(3), '-i', input, '-t', Math.max(0.001, end - start).toFixed(3),
    '-vn', '-map', '0:a:0', ...codec, output];
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-300) || `ffmpeg exited with ${code}`))));
  });
}
