import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import { AUDIO_MIME, EncodeOptions, spawnAudioStream } from './ffmpeg';

interface Entry {
  file: string;
  /** Audio entries: how to transcode. Video entries (`video: true`) serve the file itself. */
  ffmpeg?: string;
  encode?: EncodeOptions;
  cached?: string;
  video?: boolean;
}

const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
};

/**
 * Local HTTP server that feeds the webview's <audio> element.
 *
 *   GET /<id>/stream?t=<sec>  live FLAC/MP3 from ffmpeg, starting at <sec> (not seekable)
 *   GET /<id>/file            the cached FLAC/MP3, with Range support (seekable)
 *   GET /<id>/video           the video file itself, with Range support. On a remote host this goes
 *                             through a plain forwarded port, which is much faster than VS Code's
 *                             webview resource loader.
 *
 * Binds to 127.0.0.1 only; each id is a random token registered by an open editor.
 */
export class AudioServer {
  private server?: http.Server;
  private starting?: Promise<number>;
  private readonly entries = new Map<string, Entry>();

  /** Starts the server on first use and returns its origin, e.g. http://127.0.0.1:51234 */
  async origin(): Promise<string> {
    if (!this.starting) {
      this.starting = new Promise<number>((resolve, reject) => {
        const server = http.createServer((req, res) => {
          // A dropped request (seek, editor closed) can error the socket mid-write: never let that throw.
          req.on('error', () => res.destroy());
          res.on('error', () => { /* client went away */ });
          this.handle(req, res);
        });
        server.on('error', reject);
        server.on('clientError', (_err, socket) => socket.destroy());
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
        this.server = server;
      });
    }
    return `http://127.0.0.1:${await this.starting}`;
  }

  async register(entry: Entry): Promise<{ id: string; base: string }> {
    const id = crypto.randomBytes(16).toString('hex');
    this.entries.set(id, entry);
    return { id, base: `${await this.origin()}/${id}` };
  }

  setCached(id: string, file: string): void {
    const e = this.entries.get(id);
    if (e) { e.cached = file; }
  }

  unregister(id: string): void {
    this.entries.delete(id);
  }

  dispose(): void {
    this.server?.close();
    this.server = undefined;
    this.starting = undefined;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    // Webview origins are vscode-webview://…; allow them to reach this loopback server.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [, id, route] = url.pathname.split('/');
    const entry = this.entries.get(id);
    if (!entry) { res.writeHead(404).end(); return; }

    if (route === 'video' && entry.video) {
      const ext = entry.file.slice(entry.file.lastIndexOf('.')).toLowerCase();
      void this.file(entry.file, VIDEO_MIME[ext] ?? 'video/mp4', req, res);
    }
    else if (!entry.encode || !entry.ffmpeg) { res.writeHead(404).end(); }
    else if (route === 'stream') { this.stream(entry as Required<Entry>, Number(url.searchParams.get('t')) || 0, req, res); }
    else if (route === 'file' && entry.cached) { void this.file(entry.cached, AUDIO_MIME[entry.encode.format], req, res); }
    else { res.writeHead(404).end(); }
  }

  private stream(entry: Required<Entry>, t: number, req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, { 'Content-Type': AUDIO_MIME[entry.encode.format], 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') { res.end(); return; }

    const p = spawnAudioStream(entry.ffmpeg, entry.file, Math.max(0, t), entry.encode);
    p.stdout!.on('error', () => res.destroy());
    p.stdout!.pipe(res);
    p.on('error', () => res.destroy());
    // The webview drops the request when it seeks or closes: stop ffmpeg right away.
    res.on('close', () => { if (p.exitCode === null) { p.kill(); } });
  }

  private async file(path: string, mime: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let size: number;
    try {
      size = (await fs.promises.stat(path)).size;
    } catch {
      res.writeHead(404).end();
      return;
    }

    const headers: http.OutgoingHttpHeaders = { 'Content-Type': mime, 'Accept-Ranges': 'bytes' };
    let start = 0;
    let end = size - 1;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) { end = Math.min(Number(m[2]), size - 1); }
      } else {
        start = Math.max(0, size - Number(m[2])); // suffix range: last N bytes
      }
      if (start > end || start >= size) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return;
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': size });
    }

    if (req.method === 'HEAD') { res.end(); return; }
    const rs = fs.createReadStream(path, { start, end });
    rs.on('error', () => res.destroy());
    rs.pipe(res);
  }
}
