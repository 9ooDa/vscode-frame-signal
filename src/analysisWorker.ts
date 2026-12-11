// Worker thread: decodes the audio with ffmpeg and runs media/analysis.js on it,
// so the extension host's main thread stays free. Posts 'header', 'delta' (every ~250 ms), 'done'.
import { spawn } from 'child_process';
import { parentPort, workerData } from 'worker_threads';

interface Job {
  analysisJs: string;
  ffmpeg: string;
  file: string;
  sampleRate: number;
  channels: number;
  layout: number;
  duration: number;
}

const job = workerData as Job;
const port = parentPort!;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AudioAnalyzer } = require(job.analysisJs);

const ch = Math.max(1, Math.min(8, job.channels));
const analyzer = new AudioAnalyzer({ sampleRate: job.sampleRate, channels: ch, layout: job.channels <= 8 ? job.layout : 0, duration: job.duration });
port.postMessage({ type: 'header', header: analyzer.header() });

// No -ac for ≤ 8 channels: forcing the count makes ffmpeg remix layouts that are not its default
// for that count (quad → 4.0); only downmix files with more than 8 channels.
const args = ['-v', 'error', '-i', job.file, '-map', '0:a:0', '-vn', ...(job.channels > 8 ? ['-ac', '8'] : []), '-ar', String(job.sampleRate),
  '-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1'];
const p = spawn(job.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1000); });
port.on('message', (m) => { if (m === 'stop') { p.kill(); process.exit(0); } });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function transferList(d: any): ArrayBuffer[] {
  return [d.peaks.buffer, d.mel.buffer, d.lin.buffer, d.momentary.buffer, d.shortTerm.buffer];
}

let rest: Buffer = Buffer.alloc(0);
let lastPost = Date.now();
const frameBytes = 4 * ch;
p.stdout.on('data', (chunk: Buffer) => {
  const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
  const frames = Math.floor(buf.length / frameBytes);
  if (frames > 0) {
    const f = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + frames * frameBytes));
    const planes: Float32Array[] = [];
    for (let c = 0; c < ch; c++) {
      const plane = new Float32Array(frames);
      for (let i = 0, j = c; i < frames; i++, j += ch) { plane[i] = f[j]; }
      planes.push(plane);
    }
    analyzer.push(planes);
  }
  rest = Buffer.from(buf.subarray(frames * frameBytes));
  if (Date.now() - lastPost > 250) {
    lastPost = Date.now();
    const d = analyzer.takeDelta();
    port.postMessage({ type: 'delta', delta: d }, transferList(d));
  }
});
p.on('error', (e) => { port.postMessage({ type: 'error', message: String(e) }); });
p.on('close', (code) => {
  if (code !== 0 && analyzer.samples === 0) {
    port.postMessage({ type: 'error', message: stderr.trim() || `ffmpeg exited with ${code}` });
    return;
  }
  const { delta, stats } = analyzer.finish();
  port.postMessage({ type: 'delta', delta }, transferList(delta));
  const full = {
    header: { ...analyzer.header(), duration: analyzer.samples / analyzer.sampleRate },
    peaks: analyzer.peaks.slice(0, analyzer.bucketCount * ch * 3),
    mel: analyzer.mel.slice(0, analyzer.melCount * 128),
    lin: analyzer.lin.slice(0, analyzer.melCount * analyzer.linBins),
    momentary: analyzer.momentary.slice(0, analyzer.loudCount),
    shortTerm: analyzer.shortTerm.slice(0, analyzer.loudCount),
    stats,
  };
  port.postMessage({ type: 'done', stats, full });
});
