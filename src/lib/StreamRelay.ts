import http from 'http';
import { randomBytes } from 'crypto';
import { once } from 'events';
import fetch from 'node-fetch';
import AbortController from 'abort-controller';
import { type Logger } from 'yt-cast-receiver';

/**
 * googlevideo.com serves bounded byte ranges at full speed, but a request without
 * a range (what MPD sends) is throttled to about 32 KB/s or answered with 403.
 * The relay gives MPD a local URL that behaves like a plain, seekable file: it
 * answers whole-file and open-ended range requests by fetching the stream from
 * YouTube in bounded pieces and writing them out in sequence.
 *
 * Only one piece is held in flight per connection; data is passed through as it
 * arrives, with backpressure from the client socket.
 */

const PIECE_SIZE = 1024 * 1024;
const PIECE_RETRIES = 2;
// Gives up on an upstream request that delivers nothing for this long (then retries).
const UPSTREAM_IDLE_TIMEOUT_MS = 15000;
const MAX_ENTRIES = 16;

interface RelayEntry {
  url: string;
  mimeType?: string;
  contentLength?: number;
}

interface ByteRange {
  start: number;
  end: number; // inclusive
}

export default class StreamRelay {

  #logger: Logger;
  #server: http.Server | null = null;
  #port = 0;
  #entries = new Map<string, RelayEntry>();
  #connections = new Set<AbortController>();

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  async start() {
    if (this.#server) {
      return;
    }
    const server = http.createServer((req, res) => {
      this.#handle(req, res).catch((error: unknown) => {
        this.#logger.error('[ytcr] StreamRelay: request failed:', error instanceof Error ? error.message : error);
        if (!res.headersSent) {
          res.writeHead(502);
        }
        res.destroy();
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    this.#server = server;
    this.#port = (server.address() as { port: number }).port;
    this.#logger.info(`[ytcr] StreamRelay: listening on 127.0.0.1:${this.#port}`);
  }

  async stop() {
    const server = this.#server;
    this.#server = null;
    this.#entries.clear();
    for (const ac of this.#connections) {
      ac.abort();
    }
    this.#connections.clear();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  /**
   * Returns the local URL that MPD should play instead of `url`.
   */
  register(url: string, info: { mimeType?: string, contentLength?: number } = {}): string {
    if (!this.#server) {
      throw Error('StreamRelay not started');
    }
    const id = randomBytes(12).toString('hex');
    this.#entries.set(id, { url, mimeType: info.mimeType, contentLength: info.contentLength });
    // MPD's queue only ever holds the current and the prefetched track.
    while (this.#entries.size > MAX_ENTRIES) {
      this.#entries.delete(this.#entries.keys().next().value as string);
    }
    return `http://127.0.0.1:${this.#port}/${id}`;
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const entry = this.#entries.get((req.url || '').slice(1));
    if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404);
      res.end();
      return;
    }

    const ac = new AbortController();
    this.#connections.add(ac);
    res.on('close', () => {
      ac.abort();
      this.#connections.delete(ac);
    });

    if (entry.contentLength === undefined) {
      entry.contentLength = await this.#getLength(entry.url, ac);
    }
    const total = entry.contentLength;
    const requested = this.#parseRange(req.headers.range, total);
    if (requested === 'unsatisfiable') {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const range = requested || { start: 0, end: total - 1 };
    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': entry.mimeType?.split(';')[0] || 'application/octet-stream',
      'Content-Length': range.end - range.start + 1,
      'Accept-Ranges': 'bytes'
    };
    if (requested) {
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${total}`;
    }
    res.writeHead(requested ? 206 : 200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    this.#logger.debug(`[ytcr] StreamRelay: serving bytes ${range.start}-${range.end}/${total}`);

    for (let pos = range.start; pos <= range.end && !ac.signal.aborted; pos += PIECE_SIZE) {
      const pieceEnd = Math.min(pos + PIECE_SIZE - 1, range.end);
      await this.#pipePiece(entry.url, pos, pieceEnd, res, ac);
    }
    if (!ac.signal.aborted) {
      res.end();
    }
  }

  async #pipePiece(url: string, start: number, end: number, res: http.ServerResponse, ac: AbortController) {
    let written = 0;
    for (let attempt = 0; ; attempt++) {
      const from = start + written;
      const request = this.#fetchRange(url, from, end, ac);
      try {
        const upstream = await request.response;
        if (upstream.status !== 206) {
          upstream.body.resume();
          throw Error(`upstream answered ${upstream.status} to bytes=${from}-${end}`);
        }
        for await (const chunk of upstream.body) {
          request.touch();
          if (ac.signal.aborted) {
            return;
          }
          written += (chunk as Buffer).length;
          if (!res.write(chunk)) {
            await this.#drained(res);
          }
        }
        if (start + written !== end + 1) {
          throw Error(`upstream ended at ${start + written - 1}, expected ${end}`);
        }
        return;
      }
      catch (error: unknown) {
        if (ac.signal.aborted) {
          return;
        }
        if (attempt >= PIECE_RETRIES) {
          throw error;
        }
        this.#logger.warn(`[ytcr] StreamRelay: ${error instanceof Error ? error.message : String(error)}; retrying`);
      }
      finally {
        request.done();
      }
    }
  }

  // Resolves when the client socket can take more data, or is gone.
  #drained(res: http.ServerResponse) {
    return new Promise<void>((resolve) => {
      const done = () => {
        res.off('drain', done);
        res.off('close', done);
        resolve();
      };
      res.on('drain', done);
      res.on('close', done);
    });
  }

  async #getLength(url: string, ac: AbortController): Promise<number> {
    const request = this.#fetchRange(url, 0, 0, ac);
    const res = await request.response.finally(() => request.done());
    res.body.resume();
    const total = Number((res.headers.get('content-range') || '').split('/')[1]);
    if (res.status !== 206 || !Number.isFinite(total) || total <= 0) {
      throw Error(`cannot get stream length (upstream answered ${res.status})`);
    }
    return total;
  }

  /**
   * Bounded range request, aborted with the client connection (`ac`) or when
   * it stays idle for UPSTREAM_IDLE_TIMEOUT_MS. Call `touch()` on progress and
   * `done()` when finished with it.
   */
  #fetchRange(url: string, start: number, end: number, ac: AbortController) {
    const requestAC = new AbortController();
    const abort = () => requestAC.abort();
    ac.signal.addEventListener('abort', abort);
    let timer = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
    return {
      response: fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: requestAC.signal as any }),
      touch: () => {
        clearTimeout(timer);
        timer = setTimeout(abort, UPSTREAM_IDLE_TIMEOUT_MS);
      },
      done: () => {
        clearTimeout(timer);
        ac.signal.removeEventListener('abort', abort);
      }
    };
  }

  #parseRange(header: string | undefined, total: number): ByteRange | null | 'unsatisfiable' {
    const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
    if (!match || (match[1] === '' && match[2] === '')) {
      return null; // No range, or one we don't support: send the whole stream.
    }
    let start: number;
    let end: number;
    if (match[1] === '') { // Suffix range: last N bytes
      start = Math.max(total - Number(match[2]), 0);
      end = total - 1;
    }
    else {
      start = Number(match[1]);
      end = match[2] === '' ? total - 1 : Math.min(Number(match[2]), total - 1);
    }
    if (start >= total || start > end) {
      return 'unsatisfiable';
    }
    return { start, end };
  }
}
